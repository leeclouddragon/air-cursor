import { describe, expect, test } from 'bun:test';
import { highlightCodeLines, parseInline, parseMarkdown } from './markdown';

describe('parseMarkdown (GFM)', () => {
  test('parses GFM tables with alignment and inline code', () => {
    const md = [
      '| 模块 | 内存 | 状态 |',
      '| :--- | :---: | ---: |',
      '| `App.svelte` | **4.7 KB** | [文档](https://example.com) |',
      '| `markdown.ts` | ~3 KB | ~~旧版~~ 新版 |',
    ].join('\n');

    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(1);
    const tbl = blocks[0];
    expect(tbl.kind).toBe('table');
    if (tbl.kind === 'table') {
      expect(tbl.aligns).toEqual(['left', 'center', 'right']);
      expect(tbl.headers).toHaveLength(3);
      expect(tbl.rows).toHaveLength(2);
      expect(tbl.rows[0][0][0]).toEqual({ kind: 'code', value: 'App.svelte' });
      expect(tbl.rows[0][2][0]).toEqual({
        kind: 'link',
        label: '文档',
        href: 'https://example.com',
      });
    }
  });

  test('parses nested lists and GFM task checkboxes', () => {
    const md = [
      '- [x] 完成表格解析',
      '  - 支持对齐和行内代码',
      '- [ ] 补充快捷键',
    ].join('\n');

    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(1);
    const list = blocks[0];
    expect(list.kind).toBe('list');
    if (list.kind === 'list') {
      expect(list.items).toHaveLength(2);
      expect(list.items[0].checked).toBe(true);
      expect(list.items[0].children?.items).toHaveLength(1);
      expect(list.items[1].checked).toBe(false);
    }
  });

  test('parses headings H1-H6, hr, quotes with inner markdown, and unclosed streaming fences', () => {
    const md = [
      '#### 四级标题',
      '',
      '---',
      '',
      '> **重点提示**：请查看 https://cursor.com',
      '',
      '```ts',
      'const count = 42;',
    ].join('\n');

    const blocks = parseMarkdown(md);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'hr', 'quote', 'code']);
    const code = blocks[3];
    if (code.kind === 'code') {
      expect(code.lang).toBe('ts');
      expect(code.closed).toBe(false);
      expect(code.code).toBe('const count = 42;');
    }
  });

  test('parses inline bold, italic, strike, code, and links', () => {
    const tokens = parseInline('**粗体** *斜体* ~~删除~~ `code` [官网](https://example.com)');
    const kinds = tokens.filter((t) => t.kind !== 'text').map((t) => t.kind);
    expect(kinds).toEqual(['bold', 'italic', 'strike', 'code', 'link']);
  });

  test('parses inline markdown images and local file:// links', () => {
    const tokens = parseInline('See ![Preview](/tmp/shot.png) and [App.svelte](file:///Users/dev/App.svelte#L12)');
    expect(tokens.some((t) => t.kind === 'image' && t.alt === 'Preview' && t.src === '/tmp/shot.png')).toBe(true);
    expect(
      tokens.some((t) => t.kind === 'link' && t.label === 'App.svelte' && t.href === 'file:///Users/dev/App.svelte#L12')
    ).toBe(true);
  });

  test('handles adversarial malformed streaming markdown in bounded time without throwing', () => {
    const hostile = [
      '['.repeat(400) + '('.repeat(400),
      '*'.repeat(500) + '_'.repeat(500) + '`'.repeat(300),
      '| a | b |\n| --- | --- |\n' + '| x | y |\n'.repeat(200),
      '```rust\nfn main() { let s = "unclosed',
    ].join('\n\n');

    const t0 = performance.now();
    const blocks = parseMarkdown(hostile);
    const elapsed = performance.now() - t0;

    expect(blocks.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(200);
  });
});

describe('highlightCodeLines', () => {
  test('highlights TS keywords, strings, numbers, comments, and functions', () => {
    const lines = highlightCodeLines('const x = sum(10); // ok\nconst s = "hi";', 'ts');
    expect(lines).toHaveLength(2);
    expect(lines[0].some((s) => s.cls === 'kw' && s.text === 'const')).toBe(true);
    expect(lines[0].some((s) => s.cls === 'fn' && s.text === 'sum')).toBe(true);
    expect(lines[0].some((s) => s.cls === 'num' && s.text === '10')).toBe(true);
    expect(lines[0].some((s) => s.cls === 'com')).toBe(true);
    expect(lines[1].some((s) => s.cls === 'str' && s.text === '"hi"')).toBe(true);
  });

  test('classifies diff additions, deletions, and hunk headers', () => {
    const lines = highlightCodeLines('@@ -1,2 +1,2 @@\n-old\n+new\n ctx', 'diff');
    expect(lines.map((l) => l[0].cls)).toEqual(['hunk', 'del', 'add', '']);
  });
});
