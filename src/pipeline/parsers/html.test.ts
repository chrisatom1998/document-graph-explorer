import { describe, expect, it } from 'vitest';
import { parseHtml } from './html';

function encode(html: string): ArrayBuffer {
  return new TextEncoder().encode(html).buffer;
}

describe('parseHtml linear-time tag scanning and ReDoS resistance', () => {
  it('extracts title, headings, labelled links, and visible text while stripping hidden sections', () => {
    const html = [
      '<html><head><title>Spec &amp; Guide</title>',
      '<style>body { color: red; }</style>',
      '<script>const x = "<a href=\\"https://evil.example\\">bad</a>";</script>',
      '</head><body>',
      '<!-- <a href="https://comment.example">comment</a> -->',
      '<h1>Main <span>Heading</span></h1>',
      '<p>Read <a class="btn" href="https://example.com/docs">the <b>docs</b></a> and ' +
        "<a href='local.md'>local note</a>.</p>",
      '<noscript>Hidden fallback</noscript>',
      '<p><a href="#section">jump</a></p>',
      '</body></html>',
    ].join('\n');

    const parsed = parseHtml(encode(html), 'spec.html');
    expect(parsed.title).toBe('Spec & Guide');
    expect(parsed.headings).toEqual(['Main Heading']);
    expect(parsed.mdLinkTargets).toEqual(['https://example.com/docs', 'local.md']);
    expect(parsed.docLinks).toEqual([
      { text: 'the docs', url: 'https://example.com/docs' },
      { text: 'local note', url: 'local.md' },
    ]);
    expect(parsed.text).toContain('Main Heading');
    expect(parsed.text).toContain('Read the docs and local note');
    expect(parsed.text).not.toContain('color: red');
    expect(parsed.text).not.toContain('Hidden fallback');
    expect(parsed.text).not.toContain('evil.example');
  });

  it('handles thousands of unclosed anchor, script, style, comment, heading, and title tags in milliseconds', () => {
    const payloads = [
      '<a href="x">'.repeat(20_000) + '<p>tail</p>',
      '<script>'.repeat(20_000) + '<p>tail</p>',
      '<style>'.repeat(20_000) + '<p>tail</p>',
      '<!--'.repeat(20_000) + '<p>tail</p>',
      '<h1>'.repeat(20_000) + '<p>tail</p>',
      '<title>'.repeat(20_000) + '<p>tail</p>',
      '<a '.repeat(20_000) + 'tail',
      '<script></scriptx>'.repeat(10_000) + '<p>tail</p>',
    ];

    const t0 = performance.now();
    for (const payload of payloads) {
      const parsed = parseHtml(encode(payload), 'hostile.html');
      expect(parsed.status).toBe('ok');
      expect(parsed.text).toContain('tail');
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(1000);
  });

  it('preserves headings, anchors, and text when content has unescaped < or quoted >', () => {
    const h = parseHtml(encode('<h1>x < y</h1><p>Body text</p><h1>Second</h1>'), 'cmp.html');
    expect(h.headings).toEqual(['x < y', 'Second']);
    expect(h.text).toContain('x < y');
    expect(h.text).toContain('Body text');

    const linkCmp = parseHtml(encode('<a href="https://example.com">x < y</a><p>After</p>'), 'linkcmp.html');
    expect(linkCmp.docLinks).toEqual([{ text: 'x < y', url: 'https://example.com' }]);
    expect(linkCmp.text).toContain('After');

    const pCmp = parseHtml(encode('<p>a < b</p><p>Next</p>'), 'pcmp.html');
    expect(pCmp.text).toBe('a < b\n\nNext');

    const quotedGt = parseHtml(
      encode('<a title="a > b" href="https://example.com/a>b">Link</a>'),
      'quoted.html',
    );
    expect(quotedGt.mdLinkTargets).toEqual(['https://example.com/a>b']);
    expect(quotedGt.docLinks).toEqual([{ text: 'Link', url: 'https://example.com/a>b' }]);
    expect(quotedGt.text).toBe('Link');
  });

  it('does not let </head> inside script or comments close <head> early', () => {
    const scriptCase = parseHtml(
      encode('<head><script>const s = "</head>"; alert("LEAKED_JS");</script></head><body><p>Real</p></body>'),
      'head-script.html',
    );
    expect(scriptCase.text).toBe('Real');

    const commentCase = parseHtml(
      encode('<head><!-- </head> --><style>.secret{color:red}</style></head><body><p>Real</p></body>'),
      'head-comment.html',
    );
    expect(commentCase.text).toBe('Real');
  });

  it('handles pathological unescaped <a <a sequences in linear time', () => {
    const payload = '<a '.repeat(20_000) + 'tail';
    const t0 = performance.now();
    const parsed = parseHtml(encode(payload), 'lt-storm.html');
    expect(parsed.status).toBe('ok');
    expect(parsed.text).toContain('tail');
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
