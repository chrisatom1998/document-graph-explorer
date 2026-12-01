/**
 * Office Open XML parser (.docx/.pptx/.xlsx). These formats are ZIP
 * containers with XML parts; JSZip handles the package layer and
 * fast-xml-parser keeps the XML traversal worker-safe.
 */

import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import type { LinkRef, NodeStatus } from '../../model/types';
import { cleanFilename, type ParserResult } from './txt';

type XmlNode = Record<string, unknown>;

// Zip-bomb hardening: a crafted .docx/.pptx/.xlsx can declare a tiny
// compressed part (or falsify its central-directory uncompressedSize) that
// inflates to gigabytes, exhausting tab memory long before the caller sees any
// output. Streaming bounded inflation aborts as soon as either the per-entry
// cap or the cumulative per-document cap is exceeded.
export const MAX_ZIP_ENTRY_BYTES = 40 * 1024 * 1024;
export const MAX_TOTAL_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
// Slide count cap for pptx — mirrors the per-part cap's intent for decks
// with an implausible number of slides (each slide is its own zip entry, so
// the per-entry cap alone doesn't bound the total slide count).
export const MAX_PPTX_SLIDES = 300;
// Same idea for xlsx worksheets — each sheet is a separate inflated XML
// part, so the per-entry cap alone doesn't bound total sheet count.
export const MAX_XLSX_SHEETS = 200;

export interface OfficeParseLimits {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

interface ZipReadBudget {
  totalBytes: number;
  exhausted: boolean;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

type InternalStreamEntry = JSZip.JSZipObject & {
  internalStream?: (type: 'uint8array') => JSZip.JSZipStreamHelper<Uint8Array>;
};

function createZipReadBudget(
  maxEntryBytes = MAX_ZIP_ENTRY_BYTES,
  maxTotalBytes = MAX_TOTAL_DECOMPRESSED_BYTES,
): ZipReadBudget {
  return { totalBytes: 0, exhausted: false, maxEntryBytes, maxTotalBytes };
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  preserveOrder: true,
  textNodeName: '#text',
  attributeNamePrefix: '@_',
  trimValues: false,
  parseTagValue: false,
});

function parseXml(xml: string): XmlNode[] {
  const parsed = xmlParser.parse(xml) as unknown;
  return Array.isArray(parsed) ? (parsed as XmlNode[]) : [];
}

function nodeName(node: XmlNode): string {
  return Object.keys(node).find((k) => k !== ':@') ?? '';
}

function children(node: XmlNode): XmlNode[] {
  const name = nodeName(node);
  const value = node[name];
  return Array.isArray(value) ? (value as XmlNode[]) : [];
}

function attrs(node: XmlNode): Record<string, string> {
  const raw = node[':@'];
  return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
}

function attr(node: XmlNode, localName: string): string | undefined {
  const all = attrs(node);
  return all[`@_${localName}`] ?? Object.entries(all).find(([k]) => k.endsWith(`:${localName}`))?.[1];
}

function textValue(node: XmlNode): string {
  const value = node['#text'];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function walk(nodes: XmlNode[], visit: (node: XmlNode, name: string) => void): void {
  for (const node of nodes) {
    const name = nodeName(node);
    if (!name) continue;
    visit(node, name);
    walk(children(node), visit);
  }
}

function elements(nodes: XmlNode[], names: ReadonlySet<string>): XmlNode[] {
  const out: XmlNode[] = [];
  walk(nodes, (node, name) => {
    if (names.has(name)) out.push(node);
  });
  return out;
}

function collectText(nodes: XmlNode[]): string {
  const parts: string[] = [];
  const visit = (node: XmlNode): void => {
    const name = nodeName(node);
    if (name === '#text') {
      parts.push(textValue(node));
    } else if (name === 'w:t' || name === 'a:t' || name === 't') {
      const value = children(node).map(textValue).join('');
      if (value) parts.push(value);
    } else if (name === 'w:tab') {
      parts.push('\t');
    } else if (name === 'w:br') {
      parts.push('\n');
    } else {
      for (const child of children(node)) visit(child);
    }
  };
  for (const node of nodes) visit(node);
  return parts.join('');
}

function normalizeLines(lines: string[]): string {
  return lines
    .map((line) => line.replace(/[ \t\r\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function numericSort(a: string, b: string): number {
  const na = Number(a.match(/(\d+)(?=\.[^.]+$)/)?.[1] ?? 0);
  const nb = Number(b.match(/(\d+)(?=\.[^.]+$)/)?.[1] ?? 0);
  return na - nb || a.localeCompare(b);
}

/**
 * JSZip records each entry's uncompressed size from the central directory
 * while parsing the archive layout — BEFORE `.async()` actually inflates
 * anything — so this is available for a cheap pre-check. `_data` isn't part
 * of JSZip's public d.ts (undocumented internal), so it's read defensively:
 * if a future JSZip version doesn't expose it, `declared` is just
 * `undefined` and this falls through to the post-decompress length check
 * in zipText below instead of throwing.
 */
function declaredUncompressedSize(entry: JSZip.JSZipObject): number | undefined {
  const size = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data
    ?.uncompressedSize;
  return typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : undefined;
}

async function zipText(zip: JSZip, path: string, budget: ZipReadBudget): Promise<string | null> {
  if (budget.exhausted) return null;
  const entry = zip.file(path) as InternalStreamEntry | null;
  if (!entry || entry.dir) return null;

  const declared = declaredUncompressedSize(entry);
  if (declared !== undefined) {
    if (declared > budget.maxEntryBytes) {
      // Oversized part — treat like a missing one; callers already handle a
      // missing part by falling back to "unreadable"/empty text.
      return null;
    }
    if (budget.totalBytes + declared > budget.maxTotalBytes) {
      budget.exhausted = true;
      return null;
    }
  }

  if (typeof entry.internalStream === 'function') {
    return new Promise<string | null>((resolve) => {
      const stream = entry.internalStream!('uint8array');
      const decoder = new TextDecoder('utf-8', { fatal: false });
      const parts: string[] = [];
      let entryBytes = 0;
      let settled = false;

      const abort = (exhausted: boolean): void => {
        if (settled) return;
        settled = true;
        if (exhausted) budget.exhausted = true;
        parts.length = 0;
        stream.pause();
        resolve(null);
      };

      stream
        .on('data', (chunk: Uint8Array) => {
          if (settled) return;
          const len = chunk.byteLength;
          entryBytes += len;
          budget.totalBytes += len;
          if (entryBytes > budget.maxEntryBytes || budget.totalBytes > budget.maxTotalBytes) {
            abort(budget.totalBytes > budget.maxTotalBytes);
            return;
          }
          parts.push(decoder.decode(chunk, { stream: true }));
        })
        .on('error', () => {
          if (settled) return;
          settled = true;
          parts.length = 0;
          resolve(null);
        })
        .on('end', () => {
          if (settled) return;
          settled = true;
          parts.push(decoder.decode());
          resolve(parts.join(''));
        })
        .resume();
    });
  }

  // Fallback for mocked JSZip objects without internalStream.
  const bytes = await entry.async('uint8array');
  budget.totalBytes += bytes.byteLength;
  if (bytes.byteLength > budget.maxEntryBytes || budget.totalBytes > budget.maxTotalBytes) {
    if (budget.totalBytes > budget.maxTotalBytes) budget.exhausted = true;
    return null;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

async function readCoreTitle(zip: JSZip, budget: ZipReadBudget): Promise<string> {
  const xml = await zipText(zip, 'docProps/core.xml', budget);
  if (!xml) return '';
  const titles = elements(parseXml(xml), new Set(['dc:title']));
  return titles
    .map((title) => collectText(children(title)).replace(/\s+/g, ' ').trim())
    .find(Boolean) ?? '';
}

function resolveZipPath(baseDir: string, target: string): string {
  if (/^[a-z]+:/i.test(target)) return target;
  const stack = target.startsWith('/') ? [] : baseDir.split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

async function readRels(
  zip: JSZip,
  path: string,
  baseDir: string,
  budget: ZipReadBudget,
  resolveInternalTargets = true,
): Promise<Map<string, string>> {
  const xml = await zipText(zip, path, budget);
  const rels = new Map<string, string>();
  if (!xml) return rels;
  for (const rel of elements(parseXml(xml), new Set(['Relationship']))) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    if (!id || !target) continue;
    const mode = attr(rel, 'TargetMode');
    rels.set(
      id,
      mode === 'External' || !resolveInternalTargets ? target : resolveZipPath(baseDir, target),
    );
  }
  return rels;
}

function result(
  name: string,
  title: string,
  text: string,
  headings: string[],
  docLinks: LinkRef[],
  status: NodeStatus = 'ok',
  warning?: string,
): ParserResult {
  return {
    title: title || headings[0] || cleanFilename(name),
    text,
    headings,
    mdLinkTargets: docLinks.map((l) => l.url),
    docLinks,
    status,
    warning,
  };
}

function emptyResult(name: string, warning: string): ParserResult {
  return result(name, cleanFilename(name), '', [], [], 'unreadable', warning);
}

function docxParagraphText(paragraph: XmlNode): string {
  return collectText(children(paragraph));
}

function docxParagraphStyle(paragraph: XmlNode): string {
  const styles = elements(children(paragraph), new Set(['w:pStyle']));
  return styles.map((s) => attr(s, 'val') ?? '').find(Boolean) ?? '';
}

async function parseDocx(zip: JSZip, name: string, budget: ZipReadBudget): Promise<ParserResult> {
  const documentXml = await zipText(zip, 'word/document.xml', budget);
  if (!documentXml) return emptyResult(name, 'No Word document body found');
  const coreTitle = await readCoreTitle(zip, budget);
  const rels = await readRels(zip, 'word/_rels/document.xml.rels', 'word', budget, false);
  const tree = parseXml(documentXml);
  const headings: string[] = [];
  const lines: string[] = [];
  const docLinks: LinkRef[] = [];

  for (const paragraph of elements(tree, new Set(['w:p']))) {
    const text = docxParagraphText(paragraph).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    lines.push(text);
    const style = docxParagraphStyle(paragraph).toLowerCase();
    if (/^heading[1-6]$/.test(style) || /^title$/.test(style)) headings.push(text);

    for (const link of elements(children(paragraph), new Set(['w:hyperlink']))) {
      const id = attr(link, 'id');
      const url = id ? rels.get(id) : undefined;
      const label = collectText(children(link)).replace(/\s+/g, ' ').trim();
      if (url && label) docLinks.push({ text: label, url });
    }
  }

  const text = normalizeLines(lines);
  return text
    ? result(name, coreTitle || cleanFilename(name), text, headings, docLinks)
    : emptyResult(name, 'No readable Word text found');
}

function pptxRunLinks(paragraph: XmlNode, rels: Map<string, string>): LinkRef[] {
  const out: LinkRef[] = [];
  for (const run of elements(children(paragraph), new Set(['a:r']))) {
    const label = collectText(children(run)).replace(/\s+/g, ' ').trim();
    if (!label) continue;
    const hlinks = elements(children(run), new Set(['a:hlinkClick', 'a:hlinkMouseOver']));
    for (const hlink of hlinks) {
      const id = attr(hlink, 'id');
      const url = id ? rels.get(id) : undefined;
      if (url) out.push({ text: label, url });
    }
  }
  return out;
}

async function parsePptx(zip: JSZip, name: string, budget: ZipReadBudget): Promise<ParserResult> {
  const coreTitle = await readCoreTitle(zip, budget);
  const presentation = await zipText(zip, 'ppt/presentation.xml', budget);
  const rels = await readRels(zip, 'ppt/_rels/presentation.xml.rels', 'ppt', budget);
  // Part filenames survive slide reordering; only the presentation list
  // records the order the author sees in PowerPoint. Deduplicate resolved
  // slide paths so repeated <p:sldId> entries referencing the same ZIP part
  // cannot amplify decompressed memory.
  const rawSlidePaths = presentation
    ? elements(parseXml(presentation), new Set(['p:sldId']))
        .map((slide) => rels.get(attrs(slide)['@_r:id']))
        .filter((path): path is string => Boolean(path))
    : Object.keys(zip.files)
        .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
        .sort(numericSort);
  const seenSlides = new Set<string>();
  const uniqueSlidePaths: string[] = [];
  for (const path of rawSlidePaths) {
    if (!seenSlides.has(path)) {
      seenSlides.add(path);
      uniqueSlidePaths.push(path);
    }
  }
  const slidePaths = uniqueSlidePaths.slice(0, MAX_PPTX_SLIDES);
  const truncated = uniqueSlidePaths.length > MAX_PPTX_SLIDES;
  if (slidePaths.length === 0) return emptyResult(name, 'No PowerPoint slides found');

  const headings: string[] = [];
  const lines: string[] = [];
  const docLinks: LinkRef[] = [];

  for (let i = 0; i < slidePaths.length; i += 1) {
    if (budget.exhausted) break;
    const path = slidePaths[i];
    const xml = await zipText(zip, path, budget);
    if (!xml) continue;
    const file = path.split('/').pop() ?? '';
    const slideRels = await readRels(zip, `ppt/slides/_rels/${file}.rels`, 'ppt/slides', budget, false);
    const paragraphs = elements(parseXml(xml), new Set(['a:p']));
    const slideLines = paragraphs
      .map((p) => collectText(children(p)).replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (slideLines.length === 0) continue;
    headings.push(slideLines[0]);
    lines.push(`Slide ${i + 1}: ${slideLines[0]}`, ...slideLines.slice(1));
    for (const paragraph of paragraphs) docLinks.push(...pptxRunLinks(paragraph, slideRels));
  }

  const text = normalizeLines(lines);
  if (!text) return emptyResult(name, 'No readable PowerPoint text found');
  if (budget.exhausted) {
    return result(
      name,
      coreTitle || cleanFilename(name),
      text,
      headings,
      docLinks,
      'partial',
      'Presentation exceeded maximum decompressed size limit',
    );
  }
  return truncated
    ? result(
        name,
        coreTitle || cleanFilename(name),
        text,
        headings,
        docLinks,
        'partial',
        `Only the first ${MAX_PPTX_SLIDES} slides were indexed`,
      )
    : result(name, coreTitle || cleanFilename(name), text, headings, docLinks);
}

async function sharedStrings(zip: JSZip, budget: ZipReadBudget): Promise<string[]> {
  const xml = await zipText(zip, 'xl/sharedStrings.xml', budget);
  if (!xml) return [];
  return elements(parseXml(xml), new Set(['si'])).map((si) =>
    collectText(children(si)).replace(/\s+/g, ' ').trim(),
  );
}

async function workbookSheets(
  zip: JSZip,
  budget: ZipReadBudget,
): Promise<{ name: string; path: string }[]> {
  const workbookXml = await zipText(zip, 'xl/workbook.xml', budget);
  if (!workbookXml) return [];
  const rels = await readRels(zip, 'xl/_rels/workbook.xml.rels', 'xl', budget);
  const seenPaths = new Set<string>();
  const sheets: { name: string; path: string }[] = [];
  for (const sheet of elements(parseXml(workbookXml), new Set(['sheet']))) {
    const name = attr(sheet, 'name') ?? 'Sheet';
    const id = attr(sheet, 'id');
    const path = id ? rels.get(id) : undefined;
    if (path && !seenPaths.has(path)) {
      seenPaths.add(path);
      sheets.push({ name, path });
    }
  }
  return sheets;
}

function cellValue(cell: XmlNode, strings: string[]): string {
  const type = attr(cell, 't');
  if (type === 'inlineStr') {
    return elements(children(cell), new Set(['is']))
      .map((n) => collectText(children(n)))
      .join('')
      .trim();
  }
  const v = elements(children(cell), new Set(['v'])).map((n) => collectText(children(n))).join('');
  if (!v) return '';
  if (type === 's') return strings[Number(v)] ?? '';
  if (type === 'b') return v === '1' ? 'TRUE' : 'FALSE';
  return v;
}

async function parseXlsx(zip: JSZip, name: string, budget: ZipReadBudget): Promise<ParserResult> {
  const coreTitle = await readCoreTitle(zip, budget);
  const allSheets = await workbookSheets(zip, budget);
  if (allSheets.length === 0) return emptyResult(name, 'No Excel worksheets found');
  const sheets = allSheets.slice(0, MAX_XLSX_SHEETS);
  const truncated = allSheets.length > MAX_XLSX_SHEETS;
  const strings = await sharedStrings(zip, budget);
  const headings: string[] = [];
  const lines: string[] = [];

  for (const sheet of sheets) {
    if (budget.exhausted) break;
    const xml = await zipText(zip, sheet.path, budget);
    if (!xml) continue;
    headings.push(sheet.name);
    lines.push(`Sheet: ${sheet.name}`);
    for (const row of elements(parseXml(xml), new Set(['row']))) {
      const values = elements(children(row), new Set(['c']))
        .map((cell) => cellValue(cell, strings))
        .map((v) => v.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (values.length > 0) lines.push(values.join(' | '));
    }
  }

  const text = normalizeLines(lines);
  if (!text) return emptyResult(name, 'No readable Excel cell text found');
  if (budget.exhausted) {
    return result(
      name,
      coreTitle || cleanFilename(name),
      text,
      headings,
      [],
      'partial',
      'Workbook exceeded maximum decompressed size limit',
    );
  }
  return truncated
    ? result(
        name,
        coreTitle || cleanFilename(name),
        text,
        headings,
        [],
        'partial',
        `Only the first ${MAX_XLSX_SHEETS} worksheets were indexed`,
      )
    : result(name, coreTitle || cleanFilename(name), text, headings, []);
}

export async function parseOffice(
  bytes: ArrayBuffer,
  name: string,
  fileType: string,
  limits?: OfficeParseLimits,
): Promise<ParserResult> {
  const zip = await JSZip.loadAsync(bytes);
  const budget = createZipReadBudget(limits?.maxEntryBytes, limits?.maxTotalBytes);
  switch (fileType) {
    case 'docx':
      return parseDocx(zip, name, budget);
    case 'pptx':
      return parsePptx(zip, name, budget);
    case 'xlsx':
      return parseXlsx(zip, name, budget);
    case 'odt':
      return parseOdt(zip, name, budget);
    case 'ods':
      return parseOds(zip, name, budget);
    case 'odp':
      return parseOdfPages(zip, name, 'ODP', budget);
    case 'odg':
      return parseOdfPages(zip, name, 'ODG', budget);
  }
  throw new Error(`Unsupported Office type: ${String(fileType)}`);
}

async function readOdfTitle(zip: JSZip, budget: ZipReadBudget): Promise<string> {
  const xml = await zipText(zip, 'meta.xml', budget);
  if (!xml) return '';
  const titles = elements(parseXml(xml), new Set(['dc:title']));
  return titles
    .map((title) => collectText(children(title)).replace(/\s+/g, ' ').trim())
    .find(Boolean) ?? '';
}

async function parseOdt(zip: JSZip, name: string, budget: ZipReadBudget): Promise<ParserResult> {
  const contentXml = await zipText(zip, 'content.xml', budget);
  if (!contentXml) return emptyResult(name, 'No ODT content found');
  
  const title = await readOdfTitle(zip, budget);
  const tree = parseXml(contentXml);
  const headings: string[] = [];
  const lines: string[] = [];
  
  walk(tree, (node, nodeName) => {
    if (nodeName === 'text:p' || nodeName === 'text:h') {
      const text = collectText(children(node)).replace(/\s+/g, ' ').trim();
      if (text) {
        lines.push(text);
        if (nodeName === 'text:h') {
          headings.push(text);
        }
      }
    }
  });
  
  const text = normalizeLines(lines);
  return text
    ? result(name, title || cleanFilename(name), text, headings, [])
    : emptyResult(name, 'No readable ODT text found');
}

async function parseOds(zip: JSZip, name: string, budget: ZipReadBudget): Promise<ParserResult> {
  const contentXml = await zipText(zip, 'content.xml', budget);
  if (!contentXml) return emptyResult(name, 'No ODS content found');
  
  const title = await readOdfTitle(zip, budget);
  const tree = parseXml(contentXml);
  const lines: string[] = [];
  const headings: string[] = [];
  
  for (const table of elements(tree, new Set(['table:table']))) {
    const tableName = attr(table, 'name') ?? 'Sheet';
    headings.push(tableName);
    lines.push(`Sheet: ${tableName}`);
    
    for (const row of elements(children(table), new Set(['table:table-row']))) {
      const rowValues: string[] = [];
      for (const cell of elements(children(row), new Set(['table:table-cell']))) {
        const pTags = elements(children(cell), new Set(['text:p']));
        // Sometimes text is directly in the cell or other elements, though
        // typically it lives in text:p nodes.
        const cellText = (pTags.length > 0
          ? pTags.map(p => collectText(children(p))).join(' ')
          : collectText(children(cell)))
          .replace(/\s+/g, ' ')
          .trim();
        if (cellText) rowValues.push(cellText);
      }
      if (rowValues.length > 0) {
        lines.push(rowValues.join(' | '));
      }
    }
  }
  
  const text = normalizeLines(lines);
  return text
    ? result(name, title || cleanFilename(name), text, headings, [])
    : emptyResult(name, 'No readable ODS text found');
}

async function parseOdfPages(
  zip: JSZip,
  name: string,
  kind: 'ODP' | 'ODG',
  budget: ZipReadBudget,
): Promise<ParserResult> {
  const contentXml = await zipText(zip, 'content.xml', budget);
  if (!contentXml) return emptyResult(name, `No ${kind} content found`);
  
  const title = await readOdfTitle(zip, budget);
  const tree = parseXml(contentXml);
  const lines: string[] = [];
  const headings: string[] = [];
  
  const pages = elements(tree, new Set(['draw:page']));
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pageName = attr(page, 'name') ?? `Slide ${i + 1}`;
    const pageLines: string[] = [];
    
    walk([page], (node, nodeName) => {
      if (nodeName === 'text:p') {
        const text = collectText(children(node)).replace(/\s+/g, ' ').trim();
        if (text) pageLines.push(text);
      }
    });
    
    if (pageLines.length > 0) {
      headings.push(pageLines[0]);
      lines.push(`${pageName}: ${pageLines[0]}`, ...pageLines.slice(1));
    }
  }
  
  const text = normalizeLines(lines);
  return text
    ? result(name, title || cleanFilename(name), text, headings, [])
    : emptyResult(name, `No readable ${kind} text found`);
}
