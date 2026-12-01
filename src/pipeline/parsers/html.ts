/**
 * WORKER-SAFE HTML → visible-text parser. No DOMParser (unavailable in
 * workers): script/style/head are stripped via regex, block-level tags
 * become newlines, remaining tags become spaces, common entities decoded.
 */

import type { LinkRef } from '../../model/types';
import { cleanFilename, decodeText, type ParserResult } from './txt';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function fromCodePointSafe(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => fromCodePointSafe(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => fromCodePointSafe(parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

function isHtmlWhitespace(code: number): boolean {
  return (
    code === 32 || // space
    code === 9 || // \t
    code === 10 || // \n
    code === 13 || // \r
    code === 12 || // \f
    code === 11 // \v
  );
}

function isAsciiWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function matchesAsciiIgnoreCase(str: string, pos: number, lowerNeedle: string): boolean {
  if (pos + lowerNeedle.length > str.length) return false;
  for (let j = 0; j < lowerNeedle.length; j += 1) {
    let c = str.charCodeAt(pos + j);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== lowerNeedle.charCodeAt(j)) return false;
  }
  return true;
}

function isTagBoundary(str: string, pos: number): boolean {
  return pos >= str.length || !isAsciiWordChar(str.charCodeAt(pos));
}

function isTagStartChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 47 || // /
    code === 33 || // !
    code === 63 // ?
  );
}

/**
 * Find the closing `>` of an HTML tag starting at `lt` in strict O(N) time.
 * Respects quoted attribute values (so `>` inside quotes does not split the tag)
 * and treats unescaped `<` (not starting a tag, or followed by another unquoted
 * `<` before `>`) as literal text by advancing directly to `next`.
 */
function findTagEnd(str: string, lt: number): { gt: number; next: number } {
  const len = str.length;
  if (lt + 1 >= len || !isTagStartChar(str.charCodeAt(lt + 1))) {
    return { gt: -1, next: lt + 1 };
  }
  let quote = 0;
  for (let p = lt + 2; p < len; p += 1) {
    const c = str.charCodeAt(p);
    if (quote !== 0) {
      if (c === quote) quote = 0;
    } else if (c === 34 /* '"' */ || c === 39 /* "'" */) {
      quote = c;
    } else if (c === 62 /* '>' */) {
      return { gt: p, next: p + 1 };
    } else if (c === 60 /* '<' */) {
      return { gt: -1, next: p };
    }
  }
  return { gt: -1, next: len };
}

function stripHtmlTagsLinear(fragment: string): string {
  if (!fragment.includes('<')) return fragment;
  const out: string[] = [];
  let i = 0;
  while (i < fragment.length) {
    const lt = fragment.indexOf('<', i);
    if (lt === -1) {
      out.push(fragment.slice(i));
      break;
    }
    if (lt > i) out.push(fragment.slice(i, lt));
    const { gt, next } = findTagEnd(fragment, lt);
    if (gt === -1) {
      out.push(fragment.slice(lt, next));
      i = next;
      continue;
    }
    out.push(' ');
    i = gt + 1;
  }
  return out.join('');
}

function stripTags(fragment: string): string {
  return decodeEntities(stripHtmlTagsLinear(fragment))
    .replace(/\s+/g, ' ')
    .trim();
}

function findClosingTag(
  str: string,
  lowerTag: string,
  fromIndex: number,
): { start: number; end: number } | null {
  let pos = fromIndex;
  while (pos < str.length) {
    const idx = str.indexOf('</', pos);
    if (idx === -1) return null;
    const nameStart = idx + 2;
    if (matchesAsciiIgnoreCase(str, nameStart, lowerTag)) {
      let p = nameStart + lowerTag.length;
      while (p < str.length && isHtmlWhitespace(str.charCodeAt(p))) p += 1;
      if (p < str.length && str.charCodeAt(p) === 62 /* '>' */) {
        return { start: idx, end: p + 1 };
      }
    }
    pos = idx + 2;
  }
  return null;
}

function extractTitle(raw: string): string {
  let pos = 0;
  while (pos < raw.length) {
    const lt = raw.indexOf('<', pos);
    if (lt === -1) return '';
    if (matchesAsciiIgnoreCase(raw, lt + 1, 'title') && isTagBoundary(raw, lt + 6)) {
      const { gt, next } = findTagEnd(raw, lt);
      if (gt === -1) {
        pos = next;
        continue;
      }
      const close = findClosingTag(raw, 'title', gt + 1);
      if (!close) return '';
      return stripTags(raw.slice(gt + 1, close.start));
    }
    pos = lt + 1;
  }
  return '';
}

function stripHiddenPass(
  raw: string,
  tags: readonly string[],
  stripComments: boolean,
): string {
  const out: string[] = [];
  const noMoreClose = new Set<string>();
  let i = 0;
  while (i < raw.length) {
    const lt = raw.indexOf('<', i);
    if (lt === -1) {
      out.push(raw.slice(i));
      break;
    }
    if (lt > i) out.push(raw.slice(i, lt));

    if (stripComments && raw.startsWith('<!--', lt)) {
      if (!noMoreClose.has('comment')) {
        const end = raw.indexOf('-->', lt + 4);
        if (end !== -1) {
          out.push(' ');
          i = end + 3;
          continue;
        }
        noMoreClose.add('comment');
      }
      out.push('<');
      i = lt + 1;
      continue;
    }

    let matchedHidden = false;
    for (const tag of tags) {
      if (matchesAsciiIgnoreCase(raw, lt + 1, tag) && isTagBoundary(raw, lt + 1 + tag.length)) {
        if (!noMoreClose.has(tag)) {
          const { gt } = findTagEnd(raw, lt);
          const searchFrom = gt !== -1 ? gt + 1 : lt + 1 + tag.length;
          const close = findClosingTag(raw, tag, searchFrom);
          if (close) {
            out.push(' ');
            i = close.end;
            matchedHidden = true;
            break;
          }
          noMoreClose.add(tag);
        }
        break;
      }
    }
    if (matchedHidden) continue;

    out.push('<');
    i = lt + 1;
  }
  return out.join('');
}

function stripHiddenSections(raw: string): string {
  // Strip comments, <script>, <style>, and <noscript> BEFORE <head> so a
  // "</head>" string inside a script or comment cannot close <head> early.
  const withoutScripts = stripHiddenPass(raw, ['script', 'style', 'noscript'], true);
  return stripHiddenPass(withoutScripts, ['head'], false);
}

function extractHrefAttr(attrStr: string): string | null {
  let p = 0;
  const len = attrStr.length;
  while (p < len) {
    while (p < len && isHtmlWhitespace(attrStr.charCodeAt(p))) p += 1;
    if (p >= len) break;
    const nameStart = p;
    while (p < len) {
      const c = attrStr.charCodeAt(p);
      if (isHtmlWhitespace(c) || c === 61 /* '=' */ || c === 47 /* '/' */ || c === 62 /* '>' */) break;
      p += 1;
    }
    if (p === nameStart) {
      p += 1;
      continue;
    }
    const attrName = attrStr.slice(nameStart, p).toLowerCase();
    while (p < len && isHtmlWhitespace(attrStr.charCodeAt(p))) p += 1;
    if (p < len && attrStr.charCodeAt(p) === 61 /* '=' */) {
      p += 1;
      while (p < len && isHtmlWhitespace(attrStr.charCodeAt(p))) p += 1;
      let value = '';
      if (p < len && (attrStr.charCodeAt(p) === 34 /* '"' */ || attrStr.charCodeAt(p) === 39 /* "'" */)) {
        const quote = attrStr.charCodeAt(p);
        p += 1;
        const valStart = p;
        while (p < len && attrStr.charCodeAt(p) !== quote) p += 1;
        value = attrStr.slice(valStart, p);
        if (p < len) p += 1;
      } else {
        const valStart = p;
        while (p < len) {
          const c = attrStr.charCodeAt(p);
          if (isHtmlWhitespace(c) || c === 34 /* '"' */ || c === 62 /* '>' */) break;
          p += 1;
        }
        value = attrStr.slice(valStart, p);
      }
      if (attrName === 'href') return value;
    }
  }
  return null;
}

// tags whose boundaries imply a line break in the visible text
const BLOCK_TAG_SET = new Set([
  'p', 'div', 'br', 'li', 'ul', 'ol',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'tr', 'table', 'thead', 'tbody',
  'section', 'article', 'aside', 'nav', 'header', 'footer',
  'blockquote', 'pre', 'hr', 'dt', 'dd', 'figcaption',
]);

export interface ExtractedHtmlContent {
  text: string;
  headings: string[];
  linkTargets: string[];
  docLinks: LinkRef[];
}

/**
 * Single-pass linear-time HTML content extractor shared by the HTML and EPUB
 * parsers. Avoids unanchored lazy regexes that degrade to O(N^2) on thousands
 * of unclosed tags.
 */
export function extractHtmlContent(
  rawHtml: string,
  opts: { collectLinks?: boolean } = {},
): ExtractedHtmlContent {
  const collectLinks = opts.collectLinks ?? true;
  const html = stripHiddenSections(rawHtml);

  const visibleParts: string[] = [];
  const headings: string[] = [];
  const linkTargets: string[] = [];
  const docLinks: LinkRef[] = [];
  const openHeadings = new Map<string, string[]>();
  let openAnchor: { url: string; parts: string[] } | null = null;

  const appendText = (chunk: string): void => {
    visibleParts.push(chunk);
    if (openAnchor) openAnchor.parts.push(chunk);
    for (const parts of openHeadings.values()) parts.push(chunk);
  };

  const appendTagSeparator = (isBlock: boolean): void => {
    visibleParts.push(isBlock ? '\n' : ' ');
    if (openAnchor && openAnchor.parts[openAnchor.parts.length - 1] !== ' ') {
      openAnchor.parts.push(' ');
    }
    for (const parts of openHeadings.values()) {
      if (parts[parts.length - 1] !== ' ') parts.push(' ');
    }
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      appendText(html.slice(i));
      break;
    }
    if (lt > i) appendText(html.slice(i, lt));

    const { gt, next } = findTagEnd(html, lt);
    if (gt === -1) {
      appendText(html.slice(lt, next));
      i = next;
      continue;
    }

    let p = lt + 1;
    const isClosing = p < gt && html.charCodeAt(p) === 47 /* '/' */;
    if (isClosing) p += 1;
    const nameStart = p;
    while (p < gt && isAsciiAlnum(html.charCodeAt(p))) p += 1;
    const hasBoundary = p >= gt || !isAsciiWordChar(html.charCodeAt(p));
    const tagName = hasBoundary && p > nameStart ? html.slice(nameStart, p).toLowerCase() : '';

    if (isClosing && tagName) {
      let onlyWs = true;
      for (let q = p; q < gt; q += 1) {
        if (!isHtmlWhitespace(html.charCodeAt(q))) {
          onlyWs = false;
          break;
        }
      }
      if (onlyWs && tagName === 'a' && openAnchor) {
        const label = decodeEntities(openAnchor.parts.join('')).replace(/\s+/g, ' ').trim();
        docLinks.push({ text: label, url: openAnchor.url });
        openAnchor = null;
      } else if (
        onlyWs &&
        tagName.length === 2 &&
        tagName.charCodeAt(0) === 104 /* 'h' */ &&
        tagName.charCodeAt(1) >= 49 /* '1' */ &&
        tagName.charCodeAt(1) <= 54 /* '6' */
      ) {
        const level = tagName[1];
        const hParts = openHeadings.get(level);
        if (hParts) {
          const headingText = decodeEntities(hParts.join('')).replace(/\s+/g, ' ').trim();
          if (headingText) headings.push(headingText);
          openHeadings.delete(level);
        }
      }
    }

    appendTagSeparator(Boolean(tagName) && BLOCK_TAG_SET.has(tagName));

    if (!isClosing && tagName) {
      if (collectLinks && tagName === 'a') {
        const rawHref = extractHrefAttr(html.slice(p, gt));
        if (rawHref !== null) {
          const url = decodeEntities(rawHref.trim());
          if (url && !url.startsWith('#')) {
            linkTargets.push(url);
            if (!openAnchor) openAnchor = { url, parts: [] };
          }
        }
      } else if (
        tagName.length === 2 &&
        tagName.charCodeAt(0) === 104 /* 'h' */ &&
        tagName.charCodeAt(1) >= 49 /* '1' */ &&
        tagName.charCodeAt(1) <= 54 /* '6' */
      ) {
        const level = tagName[1];
        if (!openHeadings.has(level)) openHeadings.set(level, []);
      }
    }

    i = gt + 1;
  }

  let text = decodeEntities(visibleParts.join(''));
  // collapse whitespace but preserve line breaks
  text = text.replace(/[ \t\r\f\v]+/g, ' ');
  text = text
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text, headings, linkTargets, docLinks };
}

function headerValue(headers: string, name: string): string {
  const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ');
  const re = new RegExp(`^${name}\\s*:\\s*(.*)$`, 'im');
  return re.exec(unfolded)?.[1]?.trim() ?? '';
}

function splitHeaders(raw: string): { headers: string; body: string } | null {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match || match.index === undefined) return null;
  return { headers: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

function contentTypeOf(headers: string): string {
  return headerValue(headers, 'Content-Type').split(';')[0].trim().toLowerCase();
}

function boundaryOf(headers: string): string | null {
  const contentType = headerValue(headers, 'Content-Type');
  const quoted = /boundary\s*=\s*"([^"]+)"/i.exec(contentType);
  if (quoted) return quoted[1];
  const bare = /boundary\s*=\s*([^\s;]+)/i.exec(contentType);
  return bare ? bare[1] : null;
}

function decodeQuotedPrintable(input: string): string {
  const soft = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < soft.length; i += 1) {
    if (soft[i] === '=' && i + 2 < soft.length && /^[0-9A-Fa-f]{2}$/.test(soft.slice(i + 1, i + 3))) {
      bytes.push(parseInt(soft.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(soft.charCodeAt(i) & 0xff);
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
}

function decodeBase64Text(input: string): string {
  const cleaned = input.replace(/\s+/g, '');
  try {
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return input;
  }
}

function decodeTransferEncoding(body: string, encoding: string): string {
  const enc = encoding.toLowerCase();
  if (enc === 'base64') return decodeBase64Text(body);
  if (enc === 'quoted-printable') return decodeQuotedPrintable(body);
  return body;
}

function unwrapMhtml(raw: string): string {
  const preamble = splitHeaders(raw);
  if (!preamble) return raw;
  const boundary = boundaryOf(preamble.headers);
  const topType = contentTypeOf(preamble.headers);
  if (!boundary) {
    if (topType === 'text/html' || topType === 'application/xhtml+xml') {
      return decodeTransferEncoding(
        preamble.body,
        headerValue(preamble.headers, 'Content-Transfer-Encoding'),
      );
    }
    return raw;
  }

  const parts = raw.split(`--${boundary}`);
  let html: string | null = null;
  let textFallback: string | null = null;
  for (let i = 1; i < parts.length; i += 1) {
    let part = parts[i];
    if (part.startsWith('--')) break;
    part = part.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    const parsed = splitHeaders(part);
    if (!parsed) continue;
    const type = contentTypeOf(parsed.headers);
    const decoded = decodeTransferEncoding(
      parsed.body.replace(/\r?\n$/, ''),
      headerValue(parsed.headers, 'Content-Transfer-Encoding'),
    );
    if (type === 'text/html' || type === 'application/xhtml+xml') {
      html = decoded;
      break;
    }
    if (!textFallback && type.startsWith('text/')) textFallback = decoded;
  }
  return html ?? textFallback ?? raw;
}

function shouldUnwrapMhtml(raw: string, name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'mhtml' || ext === 'mht') return true;
  const head = raw.slice(0, 4096);
  return /MIME-Version\s*:/i.test(head) && /Content-Type\s*:\s*multipart\//i.test(head);
}

export function parseHtml(bytes: ArrayBuffer, name: string): ParserResult {
  let raw = decodeText(bytes);
  if (shouldUnwrapMhtml(raw, name)) raw = unwrapMhtml(raw);

  // <title> lives inside <head>, so capture it before stripping head
  const docTitle = extractTitle(raw);

  // Linear-time single-pass extraction of visible text, headings, and links
  const { text, headings, linkTargets, docLinks } = extractHtmlContent(raw, {
    collectLinks: true,
  });

  return {
    title: docTitle || cleanFilename(name),
    text,
    headings,
    mdLinkTargets: linkTargets,
    docLinks,
    status: 'ok',
  };
}
