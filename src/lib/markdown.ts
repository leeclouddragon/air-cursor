// 模块定位：零依赖、高性能 GFM Markdown 解析器与轻量语法高亮器（支持表格、嵌套列表、任务清单、链接、粗斜删、标题 H1-H6、引用、分割线、代码高亮与 Diff 着色）。

export type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'bold'; children: InlineToken[] }
  | { kind: 'italic'; children: InlineToken[] }
  | { kind: 'strike'; children: InlineToken[] }
  | { kind: 'link'; label: string; href: string };

export interface ListItemNode {
  content: InlineToken[];
  checked?: boolean; // GFM task list [ ] / [x]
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

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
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

function parseTableAligns(line: string): ('left' | 'center' | 'right')[] {
  return splitTableRow(line).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function isHrLine(line: string): boolean {
  const t = line.trim();
  return /^([-*_])(?:\s*\1){2,}$/.test(t);
}

function listLineMatch(line: string): {
  indent: number;
  ordered: boolean;
  start: number;
  checked?: boolean;
  body: string;
} | null {
  const m = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(line);
  if (!m) return null;
  const indent = m[1].replace(/\t/g, '  ').length;
  const ordered = Boolean(m[3]);
  const start = ordered ? Number(m[3]) : 1;
  let body = m[4];
  let checked: boolean | undefined;
  const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
  if (task) {
    checked = task[1].toLowerCase() === 'x';
    body = task[2];
  }
  return { indent, ordered, start, checked, body };
}

function parseList(
  lines: string[],
  startIdx: number,
  baseIndent: number
): { block: ListBlock; nextIdx: number } {
  const first = listLineMatch(lines[startIdx])!;
  const block: ListBlock = {
    kind: 'list',
    ordered: first.ordered,
    start: first.start,
    items: [],
  };

  let i = startIdx;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      // Allow single blank line between loose list items if next non-empty line continues list
      if (i + 1 < lines.length) {
        const nextM = listLineMatch(lines[i + 1]);
        if (nextM && nextM.indent >= baseIndent) {
          i++;
          continue;
        }
      }
      break;
    }

    const m = listLineMatch(line);
    if (!m) {
      // Continuation line indented past current list item
      const leadingSpaces = /^(\s*)/.exec(line)?.[1].replace(/\t/g, '  ').length ?? 0;
      if (leadingSpaces > baseIndent && block.items.length > 0 && !line.trim().startsWith('```')) {
        const last = block.items[block.items.length - 1];
        last.content = [...last.content, { kind: 'text', value: ' ' }, ...parseInline(line.trim())];
        i++;
        continue;
      }
      break;
    }

    if (m.indent < baseIndent) break;

    if (m.indent > baseIndent) {
      if (block.items.length > 0) {
        const sub = parseList(lines, i, m.indent);
        block.items[block.items.length - 1].children = sub.block;
        i = sub.nextIdx;
        continue;
      }
    }

    if (m.indent === baseIndent && m.ordered !== block.ordered) {
      break;
    }

    block.items.push({
      content: parseInline(m.body),
      checked: m.checked,
    });
    i++;
  }

  return { block, nextIdx: i };
}

export function parseInline(raw: string, depth = 0): InlineToken[] {
  if (!raw) return [];
  if (depth > 4) return [{ kind: 'text', value: raw }];

  const tokens: InlineToken[] = [];
  // Order matters: inline code -> markdown link -> bold+italic -> bold -> strike -> italic -> bare URL
  const re =
    /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|(?<![a-zA-Z0-9_])_([^_\n]+)_(?![a-zA-Z0-9_])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: 'text', value: raw.slice(last, m.index) });
    }
    if (m[1] !== undefined) {
      tokens.push({ kind: 'code', value: m[1] });
    } else if (m[2] !== undefined && m[3] !== undefined) {
      tokens.push({ kind: 'link', label: m[2], href: m[3] });
    } else if (m[4] !== undefined) {
      tokens.push({
        kind: 'bold',
        children: [{ kind: 'italic', children: parseInline(m[4], depth + 1) }],
      });
    } else if (m[5] !== undefined || m[6] !== undefined) {
      tokens.push({
        kind: 'bold',
        children: parseInline(m[5] ?? m[6], depth + 1),
      });
    } else if (m[7] !== undefined) {
      tokens.push({
        kind: 'strike',
        children: parseInline(m[7], depth + 1),
      });
    } else if (m[8] !== undefined || m[9] !== undefined) {
      tokens.push({
        kind: 'italic',
        children: parseInline(m[8] ?? m[9], depth + 1),
      });
    } else if (m[10] !== undefined) {
      tokens.push({ kind: 'link', label: m[10], href: m[10] });
    }
    last = re.lastIndex;
  }

  if (last < raw.length) {
    tokens.push({ kind: 'text', value: raw.slice(last) });
  }
  return tokens;
}

const BLOCK_CACHE_LIMIT = 180;
const blockCache = new Map<string, MdBlock[]>();

const HIGHLIGHT_CACHE_LIMIT = 256;
const highlightCache = new Map<string, HighlightSpan[][]>();

function lruGet<V>(map: Map<string, V>, key: string): V | undefined {
  const val = map.get(key);
  if (val !== undefined) {
    map.delete(key);
    map.set(key, val);
  }
  return val;
}

function lruSet<V>(map: Map<string, V>, key: string, val: V, limit: number) {
  if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

/**
 * Find the last safe top-level blank-line boundary outside fenced code blocks,
 * so live 120Hz streaming caches completed prefix blocks and only re-parses the
 * trailing paragraph/fence.
 */
function findStableSplitIndex(normalized: string): number {
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let lastSplit = -1;
  let lineStart = 0;
  const len = normalized.length;

  while (lineStart <= len) {
    let lineEnd = normalized.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = len;
    const line = normalized.slice(lineStart, lineEnd);

    if (!inFence) {
      const m = /^\s*(`{3,}|~{3,})/.exec(line);
      if (m) {
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
      } else if (line.trim() === '' && lineEnd < len) {
        // Check we're not right before a table/list continuation that needs lookahead:
        // blank lines safely separate top-level paragraphs, headings, tables, and closed fences.
        lastSplit = lineEnd + 1;
      }
    } else {
      const trimmed = line.trim();
      if (
        trimmed.length >= fenceLen &&
        trimmed[0] === fenceChar &&
        trimmed.split('').every((ch) => ch === fenceChar)
      ) {
        inFence = false;
      }
    }

    if (lineEnd === len) break;
    lineStart = lineEnd + 1;
  }

  return lastSplit;
}

export function parseMarkdown(text: string): MdBlock[] {
  if (!text) return [];
  const fullCached = lruGet(blockCache, text);
  if (fullCached) return fullCached;

  const normalized = text.includes('\r') ? text.replace(/\r\n/g, '\n') : text;
  // Incremental streaming fast-path: reuse cached parsed blocks for the stable prefix
  if (normalized.length > 240) {
    const splitAt = findStableSplitIndex(normalized);
    if (splitAt > 80 && splitAt < normalized.length) {
      const prefix = normalized.slice(0, splitAt);
      const tail = normalized.slice(splitAt);
      let prefixBlocks = lruGet(blockCache, prefix);
      if (!prefixBlocks) {
        prefixBlocks = parseMarkdownCore(prefix);
        lruSet(blockCache, prefix, prefixBlocks, BLOCK_CACHE_LIMIT);
      }
      const tailBlocks = parseMarkdownCore(tail);
      const combined = [...prefixBlocks, ...tailBlocks];
      lruSet(blockCache, text, combined, BLOCK_CACHE_LIMIT);
      return combined;
    }
  }

  const parsed = parseMarkdownCore(normalized);
  lruSet(blockCache, text, parsed, BLOCK_CACHE_LIMIT);
  return parsed;
}

function parseMarkdownCore(normalized: string): MdBlock[] {
  if (!normalized) return [];
  const lines = normalized.split('\n');
  const out: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. Fenced code block (supports ``` or ~~~ with optional indentation)
    const fence = /^(\s*)(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/.exec(line);
    if (fence) {
      const marker = fence[2][0];
      const markerLen = fence[2].length;
      const lang = fence[3].trim();
      const buf: string[] = [];
      let closed = false;
      i++;
      while (i < lines.length) {
        const closeRe = new RegExp(`^\\s*${marker}{${markerLen},}\\s*$`);
        if (closeRe.test(lines[i])) {
          closed = true;
          i++;
          break;
        }
        buf.push(lines[i]);
        i++;
      }
      out.push({ kind: 'code', lang, code: buf.join('\n'), closed });
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // 2. Horizontal rule
    if (isHrLine(line)) {
      out.push({ kind: 'hr' });
      i++;
      continue;
    }

    // 3. ATX Heading (# .. ######)
    const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line.trim());
    if (hm) {
      out.push({
        kind: 'heading',
        level: hm[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        content: parseInline(hm[2]),
      });
      i++;
      continue;
    }

    // 4. GFM Table (header row + separator row)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(line).map((c) => parseInline(c));
      const aligns = parseTableAligns(lines[i + 1]);
      const rows: InlineToken[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (isTableSeparator(lines[i])) {
          i++;
          continue;
        }
        const cells = splitTableRow(lines[i]).map((c) => parseInline(c));
        while (cells.length < headers.length) cells.push([]);
        rows.push(cells.slice(0, headers.length));
        i++;
      }
      out.push({ kind: 'table', headers, aligns, rows });
      continue;
    }

    // 5. Blockquote (recursively parses inner markdown!)
    if (/^\s*>\s?/.test(line)) {
      const qbuf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qbuf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push({ kind: 'quote', blocks: parseMarkdown(qbuf.join('\n')) });
      continue;
    }

    // 6. List (supports nested indentation + GFM task checkboxes)
    const lm = listLineMatch(line);
    if (lm) {
      const parsed = parseList(lines, i, lm.indent);
      out.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }

    // 7. Paragraph (stops cleanly before any block starter)
    const pbuf: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim()) break;
      if (/^\s*(`{3,}|~{3,})/.test(next)) break;
      if (/^#{1,6}\s+/.test(next.trim())) break;
      if (isHrLine(next)) break;
      if (/^\s*>\s?/.test(next)) break;
      if (listLineMatch(next)) break;
      if (
        next.includes('|') &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      ) {
        break;
      }
      pbuf.push(next);
      i++;
    }
    out.push({ kind: 'para', content: parseInline(pbuf.join('\n')) });
  }

  return out;
}

// Lightweight, zero-dependency syntax highlighter for common languages & diffs
const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'default', 'def', 'defer', 'delete', 'do', 'elif', 'else', 'enum', 'export',
  'extends', 'extern', 'false', 'finally', 'fn', 'for', 'from', 'func',
  'function', 'go', 'if', 'impl', 'import', 'in', 'interface', 'let', 'loop',
  'match', 'mod', 'mut', 'new', 'nil', 'none', 'null', 'package', 'private',
  'pub', 'public', 'raise', 'ref', 'return', 'self', 'Self', 'static', 'struct',
  'super', 'switch', 'this', 'throw', 'trait', 'true', 'try', 'type', 'typeof',
  'undefined', 'unsafe', 'use', 'var', 'void', 'where', 'while', 'yield',
  'None', 'True', 'False', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE',
  'DELETE', 'CREATE', 'TABLE', 'ORDER', 'BY', 'LIMIT', 'AND', 'OR', 'NOT',
]);

export function highlightCodeLines(code: string, lang: string): HighlightSpan[][] {
  const cacheKey = `${lang}\0${code}`;
  const cached = lruGet(highlightCache, cacheKey);
  if (cached) return cached;
  const result = highlightCodeLinesCore(code, lang);
  lruSet(highlightCache, cacheKey, result, HIGHLIGHT_CACHE_LIMIT);
  return result;
}

function highlightCodeLinesCore(code: string, lang: string): HighlightSpan[][] {
  const lower = lang.toLowerCase();
  const rawLines = code.split('\n');

  if (lower === 'diff' || lower === 'patch') {
    return rawLines.map((line) => {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || line.startsWith('diff ')) {
        return [{ cls: 'hunk', text: line }];
      }
      if (line.startsWith('+')) return [{ cls: 'add', text: line }];
      if (line.startsWith('-')) return [{ cls: 'del', text: line }];
      return [{ cls: '', text: line }];
    });
  }

  const hashComment =
    lower === 'py' ||
    lower === 'python' ||
    lower === 'sh' ||
    lower === 'bash' ||
    lower === 'zsh' ||
    lower === 'shell' ||
    lower === 'yaml' ||
    lower === 'yml' ||
    lower === 'toml';

  const tokenRe = hashComment
    ? /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g
    : /(\/\/.*$|\/\*.*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;

  return rawLines.map((line) => {
    if (!line) return [{ cls: '', text: '' }];
    const spans: HighlightSpan[] = [];
    let last = 0;
    tokenRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > last) {
        spans.push({ cls: '', text: line.slice(last, m.index) });
      }
      if (m[1] !== undefined) {
        spans.push({ cls: 'com', text: m[1] });
      } else if (m[2] !== undefined) {
        spans.push({ cls: 'str', text: m[2] });
      } else if (m[3] !== undefined) {
        spans.push({ cls: 'num', text: m[3] });
      } else if (m[4] !== undefined) {
        const word = m[4];
        const nextChar = line[tokenRe.lastIndex];
        if (KEYWORDS.has(word)) {
          spans.push({ cls: 'kw', text: word });
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
          spans.push({ cls: 'typ', text: word });
        } else if (nextChar === '(') {
          spans.push({ cls: 'fn', text: word });
        } else {
          spans.push({ cls: '', text: word });
        }
      }
      last = tokenRe.lastIndex;
    }
    if (last < line.length) {
      spans.push({ cls: '', text: line.slice(last) });
    }
    return spans;
  });
}
