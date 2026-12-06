// Zero-dependency incremental GFM Markdown parser + LRU syntax highlighter.

export type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'bold'; children: InlineToken[] }
  | { kind: 'italic'; children: InlineToken[] }
  | { kind: 'strike'; children: InlineToken[] }
  | { kind: 'image'; alt: string; src: string }
  | { kind: 'link'; label: string; href: string };

export interface ListItemNode {
  content: InlineToken[];
  checked?: boolean;
  children?: ListBlock;
}

export interface ListBlock {
  kind: 'list';
  ordered: boolean;
  start: number;
  items: ListItemNode[];
}

export interface TableBlock {
  kind: 'table';
  headers: InlineToken[][];
  aligns: ('left' | 'center' | 'right')[];
  rows: InlineToken[][][];
}

export type MdBlock =
  | { kind: 'code'; lang: string; code: string; closed: boolean }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; content: InlineToken[] }
  | { kind: 'hr' }
  | { kind: 'quote'; blocks: MdBlock[] }
  | ListBlock
  | TableBlock
  | { kind: 'para'; content: InlineToken[] };

export interface HighlightSpan {
  cls: '' | 'kw' | 'str' | 'num' | 'com' | 'typ' | 'fn' | 'add' | 'del' | 'hunk';
  text: string;
}

const isHr = (l: string) => /^([-*_])(?:\s*\1){2,}$/.test(l.trim());

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function isTableSep(line: string): boolean {
  const t = line.trim();
  if (!t.includes('|') || !t.includes('-')) return false;
  const cells = splitRow(t);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function tableAligns(line: string): ('left' | 'center' | 'right')[] {
  return splitRow(line).map((c) =>
    c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'
  );
}

function listMatch(line: string) {
  const m = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(line);
  if (!m) return null;
  let body = m[4];
  let checked: boolean | undefined;
  const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
  if (task) {
    checked = task[1].toLowerCase() === 'x';
    body = task[2];
  }
  return {
    indent: m[1].replace(/\t/g, '  ').length,
    ordered: Boolean(m[3]),
    start: m[3] ? Number(m[3]) : 1,
    checked,
    body,
  };
}

function parseList(lines: string[], startIdx: number, baseIndent: number): { block: ListBlock; nextIdx: number } {
  const first = listMatch(lines[startIdx])!;
  const block: ListBlock = { kind: 'list', ordered: first.ordered, start: first.start, items: [] };
  let i = startIdx;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      const next = i + 1 < lines.length ? listMatch(lines[i + 1]) : null;
      if (next && next.indent >= baseIndent) {
        i++;
        continue;
      }
      break;
    }
    const m = listMatch(line);
    if (!m) {
      const sp = /^(\s*)/.exec(line)?.[1].replace(/\t/g, '  ').length ?? 0;
      if (sp > baseIndent && block.items.length && !line.trim().startsWith('```')) {
        const last = block.items[block.items.length - 1];
        last.content = [...last.content, { kind: 'text', value: ' ' }, ...parseInline(line.trim())];
        i++;
        continue;
      }
      break;
    }
    if (m.indent < baseIndent || (m.indent === baseIndent && m.ordered !== block.ordered)) break;
    if (m.indent > baseIndent && block.items.length) {
      const sub = parseList(lines, i, m.indent);
      block.items[block.items.length - 1].children = sub.block;
      i = sub.nextIdx;
      continue;
    }
    block.items.push({ content: parseInline(m.body), checked: m.checked });
    i++;
  }
  return { block, nextIdx: i };
}

export function parseInline(raw: string, depth = 0): InlineToken[] {
  if (!raw) return [];
  if (depth > 4) return [{ kind: 'text', value: raw }];
  const tokens: InlineToken[] = [];
  const re =
    /`([^`\n]+)`|!\[([^\]\n]*)\]\(([^)\s]+)\)|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|(?<![a-zA-Z0-9_])_([^_\n]+)_(?![a-zA-Z0-9_])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let last = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(raw)) !== null; ) {
    if (m.index > last) tokens.push({ kind: 'text', value: raw.slice(last, m.index) });
    if (m[1] !== undefined) tokens.push({ kind: 'code', value: m[1] });
    else if (m[2] !== undefined) tokens.push({ kind: 'image', alt: m[2], src: m[3] });
    else if (m[4] !== undefined) tokens.push({ kind: 'link', label: m[4], href: m[5] });
    else if (m[6] !== undefined) tokens.push({ kind: 'bold', children: [{ kind: 'italic', children: parseInline(m[6], depth + 1) }] });
    else if (m[7] !== undefined || m[8] !== undefined) tokens.push({ kind: 'bold', children: parseInline(m[7] ?? m[8], depth + 1) });
    else if (m[9] !== undefined) tokens.push({ kind: 'strike', children: parseInline(m[9], depth + 1) });
    else if (m[10] !== undefined || m[11] !== undefined) tokens.push({ kind: 'italic', children: parseInline(m[10] ?? m[11], depth + 1) });
    else if (m[12] !== undefined) tokens.push({ kind: 'link', label: m[12], href: m[12] });
    last = re.lastIndex;
  }
  if (last < raw.length) tokens.push({ kind: 'text', value: raw.slice(last) });
  return tokens;
}

const blockCache = new Map<string, MdBlock[]>();
const highlightCache = new Map<string, HighlightSpan[][]>();

function lruGet<V>(m: Map<string, V>, k: string): V | undefined {
  const v = m.get(k);
  if (v !== undefined) {
    m.delete(k);
    m.set(k, v);
  }
  return v;
}

function lruSet<V>(m: Map<string, V>, k: string, v: V, max: number) {
  if (m.size >= max) {
    const old = m.keys().next().value;
    if (old !== undefined) m.delete(old);
  }
  m.set(k, v);
}

function stableSplit(text: string): number {
  let inFence = false;
  let fChar = '';
  let fLen = 0;
  let lastSplit = -1;
  for (let start = 0; start <= text.length; ) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end);
    if (!inFence) {
      const m = /^\s*(`{3,}|~{3,})/.exec(line);
      if (m) {
        inFence = true;
        fChar = m[1][0];
        fLen = m[1].length;
      } else if (!line.trim() && end < text.length) {
        lastSplit = end + 1;
      }
    } else {
      const t = line.trim();
      if (t.length >= fLen && t[0] === fChar && [...t].every((c) => c === fChar)) inFence = false;
    }
    if (end === text.length) break;
    start = end + 1;
  }
  return lastSplit;
}

export function parseMarkdown(text: string): MdBlock[] {
  if (!text) return [];
  const hit = lruGet(blockCache, text);
  if (hit) return hit;
  const norm = text.includes('\r') ? text.replace(/\r\n/g, '\n') : text;
  if (norm.length > 240) {
    const at = stableSplit(norm);
    if (at > 80 && at < norm.length) {
      const prefix = norm.slice(0, at);
      let pre = lruGet(blockCache, prefix);
      if (!pre) {
        pre = parseCore(prefix);
        lruSet(blockCache, prefix, pre, 180);
      }
      const res = [...pre, ...parseCore(norm.slice(at))];
      lruSet(blockCache, text, res, 180);
      return res;
    }
  }
  const parsed = parseCore(norm);
  lruSet(blockCache, text, parsed, 180);
  return parsed;
}

function parseCore(norm: string): MdBlock[] {
  const lines = norm.split('\n');
  const out: MdBlock[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const fence = /^(\s*)(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/.exec(line);
    if (fence) {
      const closeRe = new RegExp(`^\\s*${fence[2][0]}{${fence[2].length},}\\s*$`);
      const buf: string[] = [];
      let closed = false;
      for (i++; i < lines.length; i++) {
        if (closeRe.test(lines[i])) {
          closed = true;
          i++;
          break;
        }
        buf.push(lines[i]);
      }
      out.push({ kind: 'code', lang: fence[3].trim(), code: buf.join('\n'), closed });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    if (isHr(line)) {
      out.push({ kind: 'hr' });
      i++;
      continue;
    }
    const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line.trim());
    if (hm) {
      out.push({ kind: 'heading', level: hm[1].length as 1 | 2 | 3 | 4 | 5 | 6, content: parseInline(hm[2]) });
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitRow(line).map((c) => parseInline(c));
      const aligns = tableAligns(lines[i + 1]);
      const rows: InlineToken[][][] = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) {
        if (isTableSep(lines[i])) continue;
        const cells = splitRow(lines[i]).map((c) => parseInline(c));
        while (cells.length < headers.length) cells.push([]);
        rows.push(cells.slice(0, headers.length));
      }
      out.push({ kind: 'table', headers, aligns, rows });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const qbuf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) qbuf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push({ kind: 'quote', blocks: parseMarkdown(qbuf.join('\n')) });
      continue;
    }
    const lm = listMatch(line);
    if (lm) {
      const parsed = parseList(lines, i, lm.indent);
      out.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }
    const pbuf = [line];
    for (i++; i < lines.length; i++) {
      const n = lines[i];
      if (
        !n.trim() ||
        /^\s*(`{3,}|~{3,})/.test(n) ||
        /^#{1,6}\s+/.test(n.trim()) ||
        isHr(n) ||
        /^\s*>\s?/.test(n) ||
        listMatch(n) ||
        (n.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
      ) {
        break;
      }
      pbuf.push(n);
    }
    out.push({ kind: 'para', content: parseInline(pbuf.join('\n')) });
  }
  return out;
}

const KEYWORDS = new Set(
  'async await break case catch class const continue default def defer delete do elif else enum export extends extern false finally fn for from func function go if impl import in interface let loop match mod mut new nil none null package private pub public raise ref return self Self static struct super switch this throw trait true try type typeof undefined unsafe use var void where while yield None True False SELECT FROM WHERE INSERT UPDATE DELETE CREATE TABLE ORDER BY LIMIT AND OR NOT'.split(' ')
);
const HASH_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml']);

export function highlightCodeLines(code: string, lang: string): HighlightSpan[][] {
  const key = `${lang}\0${code}`;
  const hit = lruGet(highlightCache, key);
  if (hit) return hit;

  const lower = lang.toLowerCase();
  const raw = code.split('\n');
  let res: HighlightSpan[][];
  if (lower === 'diff' || lower === 'patch') {
    res = raw.map((l) => [
      {
        cls: /^(?:\+\+\+|---|@@|diff )/.test(l) ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '',
        text: l,
      },
    ]);
  } else {
    const re = HASH_LANGS.has(lower)
      ? /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g
      : /(\/\/.*$|\/\*.*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
    res = raw.map((line) => {
      if (!line) return [{ cls: '', text: '' }];
      const spans: HighlightSpan[] = [];
      let last = 0;
      re.lastIndex = 0;
      for (let m: RegExpExecArray | null; (m = re.exec(line)) !== null; ) {
        if (m.index > last) spans.push({ cls: '', text: line.slice(last, m.index) });
        if (m[1] !== undefined) spans.push({ cls: 'com', text: m[1] });
        else if (m[2] !== undefined) spans.push({ cls: 'str', text: m[2] });
        else if (m[3] !== undefined) spans.push({ cls: 'num', text: m[3] });
        else if (m[4] !== undefined) {
          const w = m[4];
          const cls: HighlightSpan['cls'] = KEYWORDS.has(w)
            ? 'kw'
            : /^[A-Z][A-Za-z0-9_]*$/.test(w)
              ? 'typ'
              : line[re.lastIndex] === '('
                ? 'fn'
                : '';
          spans.push({ cls, text: w });
        }
        last = re.lastIndex;
      }
      if (last < line.length) spans.push({ cls: '', text: line.slice(last) });
      return spans;
    });
  }
  lruSet(highlightCache, key, res, 256);
  return res;
}

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function highlightCodeHtml(code: string, lang: string): string {
  return highlightCodeLines(code, lang)
    .map((line) => {
      if (line.length === 1 && (line[0].cls === 'add' || line[0].cls === 'del' || line[0].cls === 'hunk')) {
        return `<span class="hl-line hl-${line[0].cls}">${escHtml(line[0].text)}</span>`;
      }
      return line.map((sp) => (sp.cls ? `<span class="hl-${sp.cls}">${escHtml(sp.text)}</span>` : escHtml(sp.text))).join('');
    })
    .join('\n');
}
