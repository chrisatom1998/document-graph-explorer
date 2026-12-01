import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { parseEpub } from './epub';

function createEpubZip(
  containerXml: string | null,
  opfXml: string | null,
  chapters: Record<string, string>,
): ArrayBuffer {
  const zip = new JSZip();
  if (containerXml !== null) {
    zip.file('META-INF/container.xml', containerXml);
  }
  if (opfXml !== null) {
    zip.file('content.opf', opfXml);
  }
  for (const [path, content] of Object.entries(chapters)) {
    zip.file(path, content);
  }
  return zip.generateAsync({ type: 'arraybuffer' }) as unknown as ArrayBuffer;
}

const VALID_CONTAINER = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

const VALID_OPF = `<?xml version="1.0"?>
<package version="2.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Test Book</dc:title>
  </metadata>
  <manifest>
    <item id="chapter1" href="chap1.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter2" href="chap2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="chapter1"/>
    <itemref idref="chapter2"/>
  </spine>
</package>`;

describe('parseEpub', () => {
  it.each(['00123', 'true', 'false'])('preserves literal metadata title %s', async (title) => {
    const bytes = await createEpubZip(VALID_CONTAINER, VALID_OPF.replace('Test Book', title), {
      'chap1.xhtml': '<p>Readable chapter</p>',
    });
    expect((await parseEpub(bytes, 'book.epub')).title).toBe(title);
  });

  it('parses basic epub with chapters', async () => {
    const zipData = await createEpubZip(VALID_CONTAINER, VALID_OPF, {
      'chap1.xhtml': '<html><body><h1>Chapter 1</h1><p>Text 1</p></body></html>',
      'chap2.xhtml': '<html><body><h2>Chapter 2</h2><p>Text 2</p></body></html>',
    });

    const result = await parseEpub(zipData, 'test.epub');
    
    expect(result.status).toBe('ok');
    expect(result.title).toBe('Test Book');
    expect(result.headings).toEqual(['Chapter 1', 'Chapter 2']);
    expect(result.text).toContain('Chapter 1\n\nText 1');
    expect(result.text).toContain('Chapter 2\n\nText 2');
  });

  it('handles missing META-INF/container.xml', async () => {
    const zipData = await createEpubZip(null, VALID_OPF, {});
    const result = await parseEpub(zipData, 'test.epub');
    expect(result.status).toBe('unreadable');
    expect(result.warning).toContain('Missing META-INF/container.xml');
  });

  it('handles missing OPF file', async () => {
    const zipData = await createEpubZip(VALID_CONTAINER, null, {});
    const result = await parseEpub(zipData, 'test.epub');
    expect(result.status).toBe('unreadable');
    expect(result.warning).toContain('Missing OPF file');
  });

  it('handles invalid zip', async () => {
    const badBytes = new TextEncoder().encode('not a zip').buffer;
    const result = await parseEpub(badBytes, 'test.epub');
    expect(result.status).toBe('unreadable');
  });

  it('deduplicates repeated spine itemrefs pointing to the same chapter part', async () => {
    const repeatedSpine = Array.from({ length: 50 }, () => '<itemref idref="chapter1"/>').join('\n');
    const opf = VALID_OPF.replace(
      '<itemref idref="chapter1"/>\n    <itemref idref="chapter2"/>',
      repeatedSpine,
    );
    const zipData = await createEpubZip(VALID_CONTAINER, opf, {
      'chap1.xhtml': '<html><body><h1>Repeated</h1><p>Only once.</p></body></html>',
    });

    const result = await parseEpub(zipData, 'dup-spine.epub');
    expect(result.status).toBe('ok');
    expect(result.headings).toEqual(['Repeated']);
    expect(result.text).toBe('Repeated\n\nOnly once.');
  });

  it('caps unique spine chapters at the configured chapter limit', async () => {
    const count = 8;
    const manifest = Array.from(
      { length: count },
      (_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`,
    ).join('\n');
    const spine = Array.from({ length: count }, (_, i) => `<itemref idref="c${i}"/>`).join('\n');
    const opf = `<?xml version="1.0"?>
<package version="2.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Long Book</dc:title></metadata>
  <manifest>${manifest}</manifest>
  <spine>${spine}</spine>
</package>`;
    const chapters: Record<string, string> = {};
    for (let i = 0; i < count; i += 1) {
      chapters[`c${i}.xhtml`] = `<html><body><h1>Chapter ${i}</h1><p>Body ${i}</p></body></html>`;
    }

    const zipData = await createEpubZip(VALID_CONTAINER, opf, chapters);
    const result = await parseEpub(zipData, 'long.epub', { maxChapters: 3 });

    expect(result.status).toBe('partial');
    expect(result.warning).toContain('first 3 chapters');
    expect(result.headings).toEqual(['Chapter 0', 'Chapter 1', 'Chapter 2']);
    expect(result.text).not.toContain('Body 3');
  });

  it('enforces a cumulative decompressed byte cap across chapters', async () => {
    const chapterBody = 'A'.repeat(2000);
    const zipData = await createEpubZip(VALID_CONTAINER, VALID_OPF, {
      'chap1.xhtml': `<html><body><h1>One</h1><p>${chapterBody}</p></body></html>`,
      'chap2.xhtml': `<html><body><h1>Two</h1><p>${chapterBody}</p></body></html>`,
    });

    // Container + OPF + chap1 fit under 3500 bytes, but chap2 pushes total over.
    const result = await parseEpub(zipData, 'cumulative.epub', {
      maxEntryBytes: 3000,
      maxTotalBytes: 3500,
    });

    expect(result.status).toBe('partial');
    expect(result.warning).toMatch(/decompressed size limit/i);
    expect(result.headings).toEqual(['One']);
    expect(result.text).not.toContain('Two');
  });

  it('aborts streaming inflation when actual bytes exceed limit despite falsified uncompressedSize', async () => {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', VALID_CONTAINER);
    zip.file('content.opf', VALID_OPF);
    // Compress a ~200 KB chapter with DEFLATE so it inflates in multiple stream chunks.
    const bigChapter = `<html><body><h1>Bomb</h1><p>${'X'.repeat(200_000)}</p></body></html>`;
    zip.file('chap1.xhtml', bigChapter, { compression: 'DEFLATE' });
    zip.file('chap2.xhtml', '<html><body><h1>Safe</h1><p>Small chapter</p></body></html>');
    const raw = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });

    // Spoof the central-directory uncompressedSize of chap1.xhtml to a tiny value (50 bytes).
    const originalLoad = JSZip.loadAsync.bind(JSZip);
    const { vi } = await import('vitest');
    const spy = vi.spyOn(JSZip, 'loadAsync').mockImplementation(async (data, opts) => {
      const loaded = await originalLoad(data, opts);
      const entry = loaded.file('chap1.xhtml') as unknown as { _data?: { uncompressedSize?: number } } | null;
      if (entry?._data) entry._data.uncompressedSize = 50;
      return loaded;
    });

    try {
      const result = await parseEpub(raw, 'spoofed.epub', {
        maxEntryBytes: 32_768,
        maxTotalBytes: 128_000,
      });
      expect(result.text).not.toContain('Bomb');
      expect(result.text).toContain('Small chapter');
    } finally {
      spy.mockRestore();
    }
  });

  it('parses EPUB chapters with thousands of unclosed tags in linear time (ReDoS regression)', async () => {
    const hostile =
      '<script>'.repeat(15_000) +
      '<!--'.repeat(15_000) +
      '<h1>'.repeat(15_000) +
      '<p>Readable tail</p>';
    const zipData = await createEpubZip(VALID_CONTAINER, VALID_OPF, {
      'chap1.xhtml': hostile,
    });

    const t0 = performance.now();
    const result = await parseEpub(zipData, 'redos.epub');
    const elapsed = performance.now() - t0;

    expect(result.status).toBe('ok');
    expect(result.text).toContain('Readable tail');
    expect(elapsed).toBeLessThan(1000);
  });
});
