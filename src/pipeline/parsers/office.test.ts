import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { parseOffice } from './office';

async function zipBuffer(files: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [path, text] of Object.entries(files)) zip.file(path, text);
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('parseOffice', () => {
  it('preserves literal identifiers and boolean words in Word and spreadsheet text', async () => {
    const literals = ['00123', 'true', 'false', '9007199254740993', '1e3'];
    const bytes = await zipBuffer({
      'word/document.xml': `<w:document><w:body>${literals.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
      'xl/workbook.xml': '<workbook><sheets><sheet name="Data" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': `<sst>${literals.map((text) => `<si><t>${text}</t></si>`).join('')}</sst>`,
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row>${literals.map((_, i) => `<c t="s"><v>${i}</v></c>`).join('')}</row></sheetData></worksheet>`,
    });
    expect((await parseOffice(bytes, 'literal.docx', 'docx')).text).toBe(literals.join('\n'));
    expect((await parseOffice(bytes, 'literal.xlsx', 'xlsx')).text).toBe(`Sheet: Data\n${literals.join(' | ')}`);
  });

  it.each(['slides/', '/ppt/slides/'])('follows presentation order with %s targets and excludes unreferenced slide parts', async (prefix) => {
    const slide = (text: string) => `<p:sld><p:cSld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:cSld></p:sld>`;
    const bytes = await zipBuffer({
      'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rId1" Target="${prefix}slide1.xml"/><Relationship Id="rId2" Target="${prefix}slide2.xml"/></Relationships>`,
      'ppt/slides/slide1.xml': slide('Last slide'),
      'ppt/slides/slide2.xml': slide('First slide'),
      'ppt/slides/slide3.xml': slide('Unused slide'),
    });
    const parsed = await parseOffice(bytes, 'reordered.pptx', 'pptx');
    expect(parsed.text).toBe('Slide 1: First slide\nSlide 2: Last slide');
    expect(parsed.headings).toEqual(['First slide', 'Last slide']);
  });

  it('extracts Word paragraphs, headings, and hyperlinks from docx packages', async () => {
    const bytes = await zipBuffer({
      'word/document.xml': [
        '<w:document xmlns:w="w" xmlns:r="r"><w:body>',
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Security Review</w:t></w:r></w:p>',
        '<w:p><w:r><w:t>See </w:t></w:r><w:hyperlink r:id="rId5"><w:r><w:t>incident runbook</w:t></w:r></w:hyperlink><w:r><w:t> before launch.</w:t></w:r></w:p>',
        '</w:body></w:document>',
      ].join(''),
      'word/_rels/document.xml.rels': [
        '<Relationships>',
        '<Relationship Id="rId5" Target="incident-runbook.md" />',
        '</Relationships>',
      ].join(''),
    });

    const parsed = await parseOffice(bytes, 'security-review.docx', 'docx');

    expect(parsed.title).toBe('Security Review');
    expect(parsed.headings).toEqual(['Security Review']);
    expect(parsed.text).toContain('See incident runbook before launch.');
    expect(parsed.docLinks).toEqual([{ text: 'incident runbook', url: 'incident-runbook.md' }]);
    expect(parsed.mdLinkTargets).toEqual(['incident-runbook.md']);
  });

  it('uses the Word filename as the docx title when metadata has no title', async () => {
    const bytes = await zipBuffer({
      'word/document.xml': [
        '<w:document xmlns:w="w"><w:body>',
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r></w:p>',
        '<w:p><w:r><w:t>The body of the document.</w:t></w:r></w:p>',
        '</w:body></w:document>',
      ].join(''),
    });

    const parsed = await parseOffice(bytes, 'customer-onboarding-playbook.docx', 'docx');

    expect(parsed.title).toBe('Customer Onboarding Playbook');
    expect(parsed.headings).toEqual(['Introduction']);
    expect(parsed.text).toContain('The body of the document.');
  });

  it('prefers Word core metadata title over filename when present', async () => {
    const bytes = await zipBuffer({
      'docProps/core.xml': [
        '<cp:coreProperties xmlns:cp="cp" xmlns:dc="dc">',
        '<dc:title>Quarterly Security Memo</dc:title>',
        '</cp:coreProperties>',
      ].join(''),
      'word/document.xml': [
        '<w:document xmlns:w="w"><w:body>',
        '<w:p><w:r><w:t>Memo body.</w:t></w:r></w:p>',
        '</w:body></w:document>',
      ].join(''),
    });

    const parsed = await parseOffice(bytes, 'draft.docx', 'docx');

    expect(parsed.title).toBe('Quarterly Security Memo');
  });

  it('extracts slide titles, body text, and run hyperlinks from pptx packages', async () => {
    const bytes = await zipBuffer({
      'ppt/slides/slide1.xml': [
        '<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>',
        '<a:p><a:r><a:t>Roadmap</a:t></a:r></a:p>',
        '<a:p><a:r><a:rPr><a:hlinkClick r:id="rId2"/></a:rPr><a:t>Q4 plan</a:t></a:r></a:p>',
        '</p:spTree></p:cSld></p:sld>',
      ].join(''),
      'ppt/slides/_rels/slide1.xml.rels': [
        '<Relationships>',
        '<Relationship Id="rId2" Target="https://example.com/q4" TargetMode="External" />',
        '</Relationships>',
      ].join(''),
    });

    const parsed = await parseOffice(bytes, 'roadmap.pptx', 'pptx');

    expect(parsed.title).toBe('Roadmap');
    expect(parsed.headings).toEqual(['Roadmap']);
    expect(parsed.text).toContain('Slide 1: Roadmap');
    expect(parsed.text).toContain('Q4 plan');
    expect(parsed.docLinks).toEqual([{ text: 'Q4 plan', url: 'https://example.com/q4' }]);
  });

  it('uses the PowerPoint filename as the title when metadata has no title', async () => {
    const bytes = await zipBuffer({
      'ppt/slides/slide1.xml': [
        '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>',
        '<a:p><a:r><a:t>Introduction</a:t></a:r></a:p>',
        '<a:p><a:r><a:t>Deck body.</a:t></a:r></a:p>',
        '</p:spTree></p:cSld></p:sld>',
      ].join(''),
    });

    const parsed = await parseOffice(bytes, 'quarterly-business-review.pptx', 'pptx');

    expect(parsed.title).toBe('Quarterly Business Review');
    expect(parsed.headings).toEqual(['Introduction']);
  });

  it('prefers PowerPoint core metadata title over filename when present', async () => {
    const bytes = await zipBuffer({
      'docProps/core.xml': [
        '<cp:coreProperties xmlns:cp="cp" xmlns:dc="dc">',
        '<dc:title>Board Roadmap</dc:title>',
        '</cp:coreProperties>',
      ].join(''),
      'ppt/slides/slide1.xml': [
        '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>',
        '<a:p><a:r><a:t>Intro Slide</a:t></a:r></a:p>',
        '</p:spTree></p:cSld></p:sld>',
      ].join(''),
    });

    const parsed = await parseOffice(bytes, 'draft.pptx', 'pptx');

    expect(parsed.title).toBe('Board Roadmap');
  });

  it('extracts worksheet names and shared-string rows from xlsx packages', async () => {
    const bytes = await zipBuffer({
      'xl/workbook.xml': [
        '<workbook xmlns:r="r"><sheets>',
        '<sheet name="Inventory" r:id="rId1" />',
        '</sheets></workbook>',
      ].join(''),
      'xl/_rels/workbook.xml.rels': [
        '<Relationships>',
        '<Relationship Id="rId1" Target="worksheets/sheet1.xml" />',
        '</Relationships>',
      ].join(''),
      'xl/sharedStrings.xml': [
        '<sst>',
        '<si><t>Service</t></si>',
        '<si><t>Owner</t></si>',
        '<si><t>Auth API</t></si>',
        '<si><t>Platform Team</t></si>',
        '</sst>',
      ].join(''),
      'xl/worksheets/sheet1.xml': [
        '<worksheet><sheetData>',
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>',
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>',
        '</sheetData></worksheet>',
      ].join(''),
    });

    const parsed = await parseOffice(bytes, 'service-inventory.xlsx', 'xlsx');

    expect(parsed.title).toBe('Service Inventory');
    expect(parsed.headings).toEqual(['Inventory']);
    expect(parsed.text).toContain('Sheet: Inventory');
    expect(parsed.text).toContain('Service | Owner');
    expect(parsed.text).toContain('Auth API | Platform Team');
  });

  it('prefers Excel core metadata title over filename when present', async () => {
    const bytes = await zipBuffer({
      'docProps/core.xml': [
        '<cp:coreProperties xmlns:cp="cp" xmlns:dc="dc">',
        '<dc:title>Service Registry</dc:title>',
        '</cp:coreProperties>',
      ].join(''),
      'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Raw" r:id="rId1" /></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" /></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="inlineStr"><is><t>Value</t></is></c></row></sheetData></worksheet>',
    });

    const parsed = await parseOffice(bytes, 'draft.xlsx', 'xlsx');

    expect(parsed.title).toBe('Service Registry');
    expect(parsed.headings).toEqual(['Raw']);
  });

  it('treats an oversized zip entry as missing instead of truncating mid-XML', async () => {
    const bytes = await zipBuffer({
      'word/document.xml': [
        '<w:document xmlns:w="w"><w:body>',
        '<w:p><w:r><w:t>Should never be indexed</w:t></w:r></w:p>',
        '</w:body></w:document>',
      ].join(''),
    });

    // Force the declared uncompressed size above the 40 MB per-entry cap
    // without allocating a multi-dozen-MB fixture.
    const originalLoad = JSZip.loadAsync.bind(JSZip);
    const loadSpy = vi.spyOn(JSZip, 'loadAsync').mockImplementation(async (data, opts) => {
      const zip = await originalLoad(data, opts);
      const entry = zip.file('word/document.xml');
      if (entry) {
        const dataField = (entry as unknown as { _data?: { uncompressedSize?: number } })._data;
        if (dataField) dataField.uncompressedSize = 50 * 1024 * 1024;
      }
      return zip;
    });

    try {
      const parsed = await parseOffice(bytes, 'huge.docx', 'docx');
      expect(parsed.status).toBe('unreadable');
      expect(parsed.text).toBe('');
      expect(parsed.warning).toMatch(/No Word document body found/i);
    } finally {
      loadSpy.mockRestore();
    }
  });

  it('extracts ODT content', async () => {
    const bytes = await zipBuffer({
      'meta.xml': '<office:document-meta><office:meta><dc:title>Test ODT</dc:title></office:meta></office:document-meta>',
      'content.xml': '<office:document-content><office:body><office:text><text:h text:outline-level="1">Heading</text:h><text:p>Paragraph</text:p></office:text></office:body></office:document-content>'
    });
    const parsed = await parseOffice(bytes, 'test.odt', 'odt');
    expect(parsed.title).toBe('Test ODT');
    expect(parsed.headings).toEqual(['Heading']);
    expect(parsed.text).toContain('Heading\nParagraph');
  });

  it('extracts ODS content', async () => {
    const bytes = await zipBuffer({
      'content.xml': '<office:document-content><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell><text:p>CellA1</text:p></table:table-cell><table:table-cell><text:p>CellB1</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>'
    });
    const parsed = await parseOffice(bytes, 'test.ods', 'ods');
    expect(parsed.headings).toEqual(['Sheet1']);
    expect(parsed.text).toContain('Sheet: Sheet1\nCellA1 | CellB1');
  });

  it('extracts ODP content', async () => {
    const bytes = await zipBuffer({
      'content.xml': '<office:document-content><office:body><office:presentation><draw:page draw:name="Slide1"><draw:frame><draw:text-box><text:p>Slide Title</text:p><text:p>Slide Text</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>'
    });
    const parsed = await parseOffice(bytes, 'test.odp', 'odp');
    expect(parsed.headings).toEqual(['Slide Title']);
    expect(parsed.text).toContain('Slide1: Slide Title\nSlide Text');
  });

  it('extracts ODG drawing text', async () => {
    const bytes = await zipBuffer({
      'meta.xml': '<office:document-meta><office:meta><dc:title>Test ODG</dc:title></office:meta></office:document-meta>',
      'content.xml': '<office:document-content><office:body><office:drawing><draw:page draw:name="Page1"><draw:frame><draw:text-box><text:p>Shape Title</text:p><text:p>Shape Text</text:p></draw:text-box></draw:frame></draw:page></office:drawing></office:body></office:document-content>'
    });
    const parsed = await parseOffice(bytes, 'test.odg', 'odg');
    expect(parsed.title).toBe('Test ODG');
    expect(parsed.headings).toEqual(['Shape Title']);
    expect(parsed.text).toContain('Page1: Shape Title\nShape Text');
  });

  it('deduplicates repeated pptx slide references pointing to the same ZIP part', async () => {
    const slide = '<p:sld><p:cSld><a:p><a:r><a:t>Repeated Slide</a:t></a:r></a:p></p:cSld></p:sld>';
    const sldIds = Array.from({ length: 40 }, (_, i) => `<p:sldId id="${256 + i}" r:id="rId1"/>`).join('');
    const bytes = await zipBuffer({
      'ppt/presentation.xml': `<p:presentation><p:sldIdLst>${sldIds}</p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide,
    });
    const parsed = await parseOffice(bytes, 'dup.pptx', 'pptx');
    expect(parsed.status).toBe('ok');
    expect(parsed.headings).toEqual(['Repeated Slide']);
    expect(parsed.text).toBe('Slide 1: Repeated Slide');
  });

  it('deduplicates repeated xlsx sheet references pointing to the same ZIP part', async () => {
    const sheets = Array.from({ length: 40 }, (_, i) => `<sheet name="Dup${i}" r:id="rId1"/>`).join('');
    const bytes = await zipBuffer({
      'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${sheets}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="inlineStr"><is><t>OnlyOnce</t></is></c></row></sheetData></worksheet>',
    });
    const parsed = await parseOffice(bytes, 'dup.xlsx', 'xlsx');
    expect(parsed.status).toBe('ok');
    expect(parsed.headings).toEqual(['Dup0']);
    expect(parsed.text).toBe('Sheet: Dup0\nOnlyOnce');
  });

  it('enforces a cumulative decompressed byte cap across pptx slides', async () => {
    const pad = 'Z'.repeat(2000);
    const bytes = await zipBuffer({
      'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>',
      'ppt/slides/slide1.xml': `<p:sld><p:cSld><a:p><a:r><a:t>Slide One ${pad}</a:t></a:r></a:p></p:cSld></p:sld>`,
      'ppt/slides/slide2.xml': `<p:sld><p:cSld><a:p><a:r><a:t>Slide Two ${pad}</a:t></a:r></a:p></p:cSld></p:sld>`,
    });
    const parsed = await parseOffice(bytes, 'cap.pptx', 'pptx', {
      maxEntryBytes: 3000,
      maxTotalBytes: 3500,
    });
    expect(parsed.status).toBe('partial');
    expect(parsed.warning).toMatch(/decompressed size limit/i);
    expect(parsed.text).toContain('Slide One');
    expect(parsed.text).not.toContain('Slide Two');
  });

  it('aborts streaming inflation on a spoofed-size DEFLATE docx zip bomb', async () => {
    const zip = new JSZip();
    const bigDoc = `<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>${'A'.repeat(200_000)}</w:t></w:r></w:p></w:body></w:document>`;
    zip.file('word/document.xml', bigDoc, { compression: 'DEFLATE' });
    const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });

    const originalLoad = JSZip.loadAsync.bind(JSZip);
    const loadSpy = vi.spyOn(JSZip, 'loadAsync').mockImplementation(async (data, opts) => {
      const loaded = await originalLoad(data, opts);
      const entry = loaded.file('word/document.xml') as unknown as { _data?: { uncompressedSize?: number } } | null;
      if (entry?._data) entry._data.uncompressedSize = 64;
      return loaded;
    });

    try {
      const parsed = await parseOffice(bytes, 'bomb.docx', 'docx', {
        maxEntryBytes: 32_768,
        maxTotalBytes: 64_000,
      });
      expect(parsed.status).toBe('unreadable');
      expect(parsed.text).toBe('');
    } finally {
      loadSpy.mockRestore();
    }
  });
});
