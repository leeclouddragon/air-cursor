// Semantic Codex Desktop / Cursor tool-call distiller:
// turns raw shell dumps (`cat ... && rg ...`, `ssh -o BatchMode=yes ...`, `python3 - <<'PY'`)
// into calm, scannable Verb + Target editorial rows while keeping full commands for click-to-expand.
import { folderName } from './helpers';

export type ToolKind = 'shell' | 'edit' | 'read' | 'search' | 'web' | 'other';

export interface FormattedTool {
  kind: ToolKind;
  verb: string;
  target: string;
  detail?: string;
  raw: string;
}

const EDIT_RE = /^(?:edit(?:ed)?|write|wrote|update[d]?|patch(?:ed)?|create[d]?|delete[d]?|apply_patch|修改|更新|通过)\b/i;
const NON_SHELL: Array<[ToolKind, RegExp, string, string, string, string, boolean]> = [
  ['edit', EDIT_RE, 'Edited', '修改', 'file', '文件', true],
  ['web', /^(?:web(?:\s+search)?|fetch|browse)\b/i, 'Web search', '联网搜索', '', '', false],
  ['read', /^(?:read|inspect|view|open|读取)\b/i, 'Read', '读取', 'file', '文件', true],
  ['search', /^(?:search(?:ed)?|grep|glob|find|list(?:ed)?|搜索)\b/i, 'Searched', '搜索', 'workspace', '工作区', false],
];

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function firstPathArg(rest: string): string {
  const toks = rest.match(/(?:'[^']*'|"[^"]*"|\S+)/g) ?? [];
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i].replace(/^['"]|['"]$/g, '');
    if (t && !t.startsWith('-') && !/^[|&;><]/.test(t) && !/^\d+[,p\d;]*$/.test(t) && (t.includes('/') || /\.[a-z0-9]{1,8}$/i.test(t))) {
      return folderName(t);
    }
  }
  return '';
}

function firstArg(rest: string): string {
  const q = rest.match(/['"]([^'"]{2,48})['"]/);
  if (q?.[1]) return clip(q[1].replace(/\s+/g, ' '), 32);
  const hit = (rest.match(/\S+/g) ?? []).find((t) => !t.startsWith('-'));
  return hit ? clip(hit.replace(/^['"]|['"]$/g, ''), 32) : '';
}

export function formatToolStep(rawLabel: string, zh = false): FormattedTool {
  const raw = rawLabel.trim();
  const v = (en: string, cn: string) => (zh ? cn : en);
  const mk = (kind: ToolKind, verb: string, target: string, detail?: string): FormattedTool =>
    detail ? { kind, verb, target, detail, raw } : { kind, verb, target, raw };

  if (!raw.startsWith('$ ') && !/^(?:bash|sh|zsh|exec|shell)\b/i.test(raw)) {
    for (const [kind, re, ve, vc, fe, fc, asFile] of NON_SHELL) {
      if (!re.test(raw)) continue;
      const rest = raw.replace(re, '').trim();
      const target = rest
        ? asFile
          ? folderName(rest.split(kind === 'edit' ? ',' : /\s+/)[0].trim())
          : clip(rest, 48)
        : v(fe, fc);
      return mk(kind, v(ve, vc), target);
    }
    return mk('other', '', clip(raw, 64));
  }

  const cmd = raw
    .replace(/^\$\s+/, '')
    .replace(/^(?:set\s+-[a-zA-Z]+(?:\s+-o\s+\S+)*\s*(?:&&|;)\s*)+/, '')
    .replace(/^cd\s+(?:'[^']*'|"[^"]*"|\S+)\s*&&\s*/, '')
    .trim();
  const seg = cmd.split(/\s*(?:&&|\|\||;)\s*/)[0]?.trim() || cmd;

  if (/^(?:cat|sed\s+-n|head|tail|nl|bat)\b/.test(seg)) {
    return mk('read', v('Read', '读取'), firstPathArg(seg.replace(/^\S+\s*/, '')) || clip(seg, 44));
  }
  if (/^(?:rg|grep|egrep|fgrep|ag|find|fd)\b/.test(seg)) {
    const rest = seg.replace(/^\S+\s*/, '');
    const file = firstPathArg(rest);
    const pat = firstArg(rest);
    return mk('search', v('Searched', '搜索'), file || pat || v('files', '文件'), file && pat && pat !== file ? pat : undefined);
  }
  if (/^(?:ls\b|git\s+ls-files\b|tree\b)/.test(seg)) {
    return mk('search', v('Listed', '列出'), firstPathArg(seg.replace(/^(?:git\s+ls-files|ls|tree)\s*/, '')) || v('project files', '项目文件'));
  }
  const gitM = seg.match(/^git\s+([a-z-]+)/);
  if (gitM) {
    const ro = /^(?:status|diff|log|remote|branch|show)$/.test(gitM[1]);
    return mk('shell', ro ? v('Checked', '检查') : v('Ran', '执行'), `git ${gitM[1]}`);
  }
  if (/^ssh\b/.test(seg)) {
    const host = seg
      .replace(/^ssh\b/, '')
      .replace(/\s+-[oLpifJWBbcDEeFIlmOQRSWw]\s+\S+/g, '')
      .replace(/\s+-[46AaCfGgKkMNnqsTtVvXxYy]+/g, '')
      .trim()
      .match(/^([a-zA-Z0-9._@-]+)/)?.[1];
    return mk('shell', v('SSH', '远程'), host || v('remote host', '远程主机'));
  }
  const scriptM = seg.match(/^(python3?|node|bun|ruby|perl|bash|sh|zsh)\b.*(?:<<|\s-[ce]\b)/);
  if (scriptM) {
    const rt = scriptM[1].startsWith('python') ? 'Python' : scriptM[1] === 'node' ? 'Node' : scriptM[1] === 'bun' ? 'Bun' : 'Shell';
    return mk('shell', v('Ran', '运行'), zh ? `${rt} 脚本` : `${rt} script`);
  }
  if (/^set\s+-[a-zA-Z]+$/.test(seg)) return mk('shell', v('Ran', '运行'), v('shell script', '脚本'));
  if (/^(?:curl|wget)\b/.test(seg)) return mk('web', v('Fetched', '请求'), seg.match(/https?:\/\/([^/\s'"]+)/)?.[1] || clip(seg, 44));
  return mk('shell', v('Ran', '运行'), clip(seg, 52));
}
