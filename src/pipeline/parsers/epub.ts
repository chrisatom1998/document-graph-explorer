import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { extractHtmlContent } from './html';
import { cleanFilename, type ParserResult } from './txt';

export const MAX_ZIP_ENTRY_BYTES = 40 * 1024 * 1024;
export const MAX_TOTAL_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_EPUB_CHAPTERS = 500;

export interface EpubParseLimits {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxChapters?: number;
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

type XmlNode = Record<string, unknown>;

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
    } else {
      for (const child of children(node)) visit(child);
    }
  };
  for (const node of nodes) visit(node);
  return parts.join('');
}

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

  const bytes = await entry.async('uint8array');
  budget.totalBytes += bytes.byteLength;
  if (bytes.byteLength > budget.maxEntryBytes || budget.totalBytes > budget.maxTotalBytes) {
    if (budget.totalBytes > budget.maxTotalBytes) budget.exhausted = true;
    return null;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function resolveZipPath(baseDir: string, target: string): string {
  if (/^[a-z]+:/i.test(target) || target.startsWith('/')) return target;
  const stack = baseDir.split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

export async function parseEpub(
  bytes: ArrayBuffer,
  name: string,
  limits?: EpubParseLimits,
): Promise<ParserResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return {
      title: cleanFilename(name),
      text: '',
      headings: [],
      mdLinkTargets: [],
      docLinks: [],
      status: 'unreadable',
      warning: 'Invalid ZIP file',
    };
  }

  const budget = createZipReadBudget(limits?.maxEntryBytes, limits?.maxTotalBytes);
  const maxChapters = limits?.maxChapters ?? MAX_EPUB_CHAPTERS;

  const containerXml = await zipText(zip, 'META-INF/container.xml', budget);
  if (!containerXml) {
    return {
      title: cleanFilename(name),
      text: '',
      headings: [],
      mdLinkTargets: [],
      docLinks: [],
      status: 'unreadable',
      warning: budget.exhausted
        ? 'EPUB exceeded maximum decompressed size limit'
        : 'Missing META-INF/container.xml',
    };
  }

  const containerTree = parseXml(containerXml);
  const rootfiles = elements(containerTree, new Set(['rootfile']));
  let opfPath = '';
  for (const rf of rootfiles) {
    const fullPath = attr(rf, 'full-path');
    if (fullPath) {
      opfPath = fullPath;
      break;
    }
  }

  if (!opfPath) {
    return {
      title: cleanFilename(name),
      text: '',
      headings: [],
      mdLinkTargets: [],
      docLinks: [],
      status: 'unreadable',
      warning: 'No OPF file found in container.xml',
    };
  }

  const opfXml = await zipText(zip, opfPath, budget);
  if (!opfXml) {
    return {
      title: cleanFilename(name),
      text: '',
      headings: [],
      mdLinkTargets: [],
      docLinks: [],
      status: 'unreadable',
      warning: budget.exhausted
        ? 'EPUB exceeded maximum decompressed size limit'
        : 'Missing OPF file',
    };
  }

  const opfTree = parseXml(opfXml);
  const baseDir = opfPath.includes('/') ? opfPath.substring(0, opfPath.lastIndexOf('/')) : '';

  // Extract title
  let title = cleanFilename(name);
  const dcTitles = elements(opfTree, new Set(['dc:title']));
  if (dcTitles.length > 0) {
    const t = collectText(children(dcTitles[0])).trim();
    if (t) title = t;
  }

  // Find manifest items
  const manifestItems = new Map<string, string>();
  const items = elements(opfTree, new Set(['item']));
  for (const item of items) {
    const id = attr(item, 'id');
    const href = attr(item, 'href');
    if (id && href) {
      manifestItems.set(id, href);
    }
  }

  // Find spine order (deduplicated and capped to prevent memory amplification)
  const spineItemRefs = elements(opfTree, new Set(['itemref']));
  const chapterPaths: string[] = [];
  const seenPaths = new Set<string>();
  let chapterLimitHit = false;
  for (const itemref of spineItemRefs) {
    const idref = attr(itemref, 'idref');
    if (idref && manifestItems.has(idref)) {
      const resolved = resolveZipPath(baseDir, manifestItems.get(idref)!);
      if (seenPaths.has(resolved)) continue;
      seenPaths.add(resolved);
      if (chapterPaths.length >= maxChapters) {
        chapterLimitHit = true;
        break;
      }
      chapterPaths.push(resolved);
    }
  }

  if (chapterPaths.length === 0) {
    return {
      title,
      text: '',
      headings: [],
      mdLinkTargets: [],
      docLinks: [],
      status: 'ok',
    };
  }

  const allHeadings: string[] = [];
  const textParts: string[] = [];

  for (const path of chapterPaths) {
    if (budget.exhausted) break;
    const htmlText = await zipText(zip, path, budget);
    if (!htmlText) continue;
    const { text, headings } = extractHtmlContent(htmlText, { collectLinks: false });
    if (text) {
      textParts.push(text);
    }
    allHeadings.push(...headings);
  }

  const combinedText = textParts.join('\n\n').trim();
  if (budget.exhausted) {
    return {
      title,
      text: combinedText,
      headings: allHeadings,
      mdLinkTargets: [],
      docLinks: [],
      status: combinedText ? 'partial' : 'unreadable',
      warning: combinedText
        ? 'EPUB exceeded maximum decompressed size limit; only partial content was indexed'
        : 'EPUB exceeded maximum decompressed size limit',
    };
  }

  if (chapterLimitHit) {
    return {
      title,
      text: combinedText,
      headings: allHeadings,
      mdLinkTargets: [],
      docLinks: [],
      status: 'partial',
      warning: `Only the first ${maxChapters} chapters were indexed`,
    };
  }

  return {
    title,
    text: combinedText,
    headings: allHeadings,
    mdLinkTargets: [],
    docLinks: [],
    status: 'ok',
  };
}
