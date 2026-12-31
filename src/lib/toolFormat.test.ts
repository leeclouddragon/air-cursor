import { describe, expect, test } from 'bun:test';

// Stub Svelte 5 $state rune for transitive helpers -> i18n.svelte.ts import in standalone bun test.
(globalThis as Record<string, unknown>).$state = <T>(v: T) => v;

const { formatToolStep } = await import('./toolFormat');

describe('formatToolStep (Codex Desktop semantic tool labels)', () => {
  test('distills noisy bash file reads, searches, git checks, ssh & python heredocs into calm editorial rows', () => {
    const cat = formatToolStep("$ cat /Users/liyunlong/.agents/skills/ego-browser/SKILL.md && ls -d /Applications");
    expect(cat.kind).toBe('read');
    expect(cat.verb).toBe('Read');
    expect(cat.target).toBe('SKILL.md');

    const rg = formatToolStep("$ rg -n 'pickDirectory|listWorkspaceRepos' src/lib/mockEngine.ts");
    expect(rg.kind).toBe('search');
    expect(rg.verb).toBe('Searched');
    expect(rg.target).toBe('mockEngine.ts');
    expect(rg.detail).toContain('pickDirectory');

    const ls = formatToolStep("$ git ls-files -co --exclude-standard && sed -n '265,405p'");
    expect(ls.kind).toBe('search');
    expect(ls.verb).toBe('Listed');
    expect(ls.target).toBe('project files');

    const git = formatToolStep("$ git remote -v | sed -E 's#a#b#' && git status");
    expect(git.kind).toBe('shell');
    expect(git.verb).toBe('Checked');
    expect(git.target).toBe('git remote');

    const ssh = formatToolStep("$ ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes clico-dev-us 'ls -d ~'");
    expect(ssh.kind).toBe('shell');
    expect(ssh.verb).toBe('SSH');
    expect(ssh.target).toBe('clico-dev-us');

    const py = formatToolStep("$ python3 - <<'PY'");
    expect(py.kind).toBe('shell');
    expect(py.verb).toBe('Ran');
    expect(py.target).toBe('Python script');

    const edit = formatToolStep('Edit src/exportCsv.ts');
    expect(edit.kind).toBe('edit');
    expect(edit.verb).toBe('Edited');
    expect(edit.target).toBe('exportCsv.ts');

    const web = formatToolStep('Web search rust tauri');
    expect(web.kind).toBe('web');
    expect(web.verb).toBe('Web search');
    expect(web.target).toBe('rust tauri');
  });

  test('supports concise ZH labels cleanly', () => {
    const pyZh = formatToolStep("$ python3 - <<'PY'", true);
    expect(pyZh.verb).toBe('运行');
    expect(pyZh.target).toBe('Python 脚本');
  });
});
