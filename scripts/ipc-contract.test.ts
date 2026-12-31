import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function toSnake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

interface RustCommandSig {
  name: string;
  hasSnakeRename: boolean;
  params: Array<{ name: string; optional: boolean }>;
}

function parseRustCommands(commandsRs: string): Map<string, RustCommandSig> {
  const map = new Map<string, RustCommandSig>();
  const lines = commandsRs.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('#[tauri::command')) continue;
    const hasSnakeRename = trimmed.includes('rename_all = "snake_case"');

    // Advance linearly past any sibling attributes or doc comments (O(n), zero regex backtracking)
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j].trim();
      if (!next || next.startsWith('#[') || next.startsWith('//')) {
        j++;
        continue;
      }
      break;
    }

    // Collect full `pub (async )?fn name(...) ->` signature up to `->`
    let sigBuf = '';
    while (j < lines.length) {
      sigBuf += `${lines[j]}\n`;
      if (lines[j].includes('->')) break;
      j++;
    }
    const fnMatch = sigBuf.match(/pub\s+(?:async\s+)?fn\s+([a-z0-9_]+)\s*\(([\s\S]*?)\)\s*->/);
    if (!fnMatch) continue;
    const name = fnMatch[1];
    const rawParams = fnMatch[2];

    // Split top-level comma-separated parameters (respecting nested <>)
    const parts: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of rawParams) {
      if (ch === '<' || ch === '(') depth++;
      else if (ch === '>' || ch === ')') depth = Math.max(0, depth - 1);
      if (ch === ',' && depth === 0) {
        if (cur.trim()) parts.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) parts.push(cur.trim());

    const params: Array<{ name: string; optional: boolean }> = [];
    for (const p of parts) {
      const colon = p.indexOf(':');
      if (colon < 0) continue;
      const pName = p.slice(0, colon).replace(/^mut\s+/, '').trim();
      const pType = p.slice(colon + 1).trim();
      // Skip Tauri-injected framework parameters
      if (/\b(?:State|WebviewWindow|AppHandle|Window)\b/.test(pType)) continue;
      params.push({ name: pName, optional: /^Option\s*</.test(pType) });
    }
    map.set(name, { name, hasSnakeRename, params });
  }
  return map;
}

function parseRegisteredHandlers(libRs: string): string[] {
  const block = libRs.match(/tauri::generate_handler!\s*\[([\s\S]*?)\]/);
  if (!block) return [];
  return [...block[1].matchAll(/commands::([a-z0-9_]+)/g)].map((m) => m[1]);
}

function parseFrontendInvokes(ipcTs: string): Array<{ cmd: string; argKeys: string[] }> {
  const results: Array<{ cmd: string; argKeys: string[] }> = [];
  const callRe = /\b(?:call|invoke)(?:<[^>]+>)?\s*\(\s*['"]([a-z0-9_]+)['"]\s*(?:,\s*(\{[\s\S]*?\}|undefined))?/g;
  for (const m of ipcTs.matchAll(callRe)) {
    const cmd = m[1];
    const objRaw = m[2];
    const argKeys: string[] = [];
    if (objRaw && objRaw.startsWith('{')) {
      const inner = objRaw.slice(1, -1);
      // Extract top-level object property keys (shorthand `task_id` or `key: expr`)
      let depth = 0;
      let token = '';
      const entries: string[] = [];
      for (const ch of inner) {
        if (ch === '{' || ch === '[' || ch === '(') depth++;
        else if (ch === '}' || ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) {
          if (token.trim()) entries.push(token.trim());
          token = '';
        } else {
          token += ch;
        }
      }
      if (token.trim()) entries.push(token.trim());
      for (const entry of entries) {
        const keyMatch = entry.match(/^([a-zA-Z0-9_]+)\s*(?::|$)/);
        if (keyMatch) argKeys.push(keyMatch[1]);
      }
    }
    results.push({ cmd, argKeys });
  }
  return results;
}

function parseRustEnumVariants(protocolRs: string, enumName: string): string[] {
  const re = new RegExp(`pub\\s+enum\\s+${enumName}\\s*\\{([\\s\\S]*?)\\n\\}`);
  const match = protocolRs.match(re);
  if (!match) return [];
  const body = match[1];
  const variants: string[] = [];
  let depth = 0;
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim();
    if (depth === 0) {
      if (!line || line.startsWith('//') || line.startsWith('#')) continue;
      const vm = line.match(/^([A-Z][A-Za-z0-9_]*)\b/);
      if (vm) variants.push(toSnake(vm[1]));
    }
    for (const ch of line) {
      if (ch === '{') depth++;
      else if (ch === '}') depth = Math.max(0, depth - 1);
    }
  }
  return variants;
}

function parseTsStringUnion(typesTs: string, typeName: string): string[] {
  const re = new RegExp(`export\\s+type\\s+${typeName}\\s*=([^;]+);`);
  const match = typesTs.match(re);
  if (!match) return [];
  return [...match[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
}

describe('Frontend <-> Rust IPC & Protocol Contract', () => {
  const libRs = read('src-tauri/src/lib.rs');
  const commandsRs = read('src-tauri/src/commands.rs');
  const protocolRs = read('src-tauri/src/protocol.rs');
  const ipcTs = read('src/lib/ipc.ts');
  const typesTs = read('src/lib/types.ts');

  test('every #[tauri::command] is registered in generate_handler![] and uses rename_all = "snake_case"', () => {
    const commands = parseRustCommands(commandsRs);
    const handlers = parseRegisteredHandlers(libRs);

    expect(commands.size).toBeGreaterThan(15);
    expect([...handlers].sort()).toEqual([...commands.keys()].sort());

    for (const [name, sig] of commands) {
      expect(sig.hasSnakeRename, `Command "${name}" must declare #[tauri::command(rename_all = "snake_case")]`).toBe(
        true
      );
    }
  });

  test('every frontend IPC call maps 1:1 to a registered Rust command with matching parameter names', () => {
    const commands = parseRustCommands(commandsRs);
    const invokes = parseFrontendInvokes(ipcTs);
    const invokedSet = new Set(invokes.map((i) => i.cmd));

    // Every registered command is called from ipc.ts (no dead/orphaned commands)
    for (const cmd of commands.keys()) {
      expect(invokedSet.has(cmd), `Registered Rust command "${cmd}" is never called in src/lib/ipc.ts`).toBe(true);
    }

    for (const inv of invokes) {
      const sig = commands.get(inv.cmd);
      expect(sig, `Frontend invokes unknown command "${inv.cmd}"`).toBeDefined();
      if (!sig) continue;

      const rustParamNames = new Set(sig.params.map((p) => p.name));
      for (const argKey of inv.argKeys) {
        expect(
          rustParamNames.has(argKey),
          `Frontend passes unknown arg "${argKey}" to "${inv.cmd}" (expected one of: ${[...rustParamNames].join(', ')})`
        ).toBe(true);
      }

      const passed = new Set(inv.argKeys);
      for (const p of sig.params) {
        if (!p.optional) {
          expect(
            passed.has(p.name),
            `Frontend omits required arg "${p.name}" when invoking "${inv.cmd}"`
          ).toBe(true);
        }
      }
    }
  });

  test('Rust protocol enums and TaskStreamPayload event kinds match src/lib/types.ts 1:1', () => {
    for (const enumName of ['RuntimeChannel', 'CliType', 'TaskStatus', 'ExecutionMode', 'StepStatus'] as const) {
      const rustVariants = parseRustEnumVariants(protocolRs, enumName).sort();
      const tsVariants = parseTsStringUnion(typesTs, enumName).sort();
      expect(tsVariants, `Enum mismatch for ${enumName}`).toEqual(rustVariants);
    }

    const rustStreamKinds = parseRustEnumVariants(protocolRs, 'TaskStreamPayload').sort();
    const payloadBlock = typesTs.match(/export\s+type\s+TaskStreamPayload\s*=([\s\S]*?)\nexport\s+/);
    expect(payloadBlock).not.toBeNull();
    const tsStreamKinds = [...(payloadBlock?.[1] ?? '').matchAll(/kind:\s*'([a-z0-9_]+)'/g)]
      .map((m) => m[1])
      .sort();
    expect(tsStreamKinds).toEqual(rustStreamKinds);
  });

  test('package.json, src-tauri/Cargo.toml, and src-tauri/tauri.conf.json share the exact same version', () => {
    const pkg = JSON.parse(read('package.json')) as { version: string };
    const tauri = JSON.parse(read('src-tauri/tauri.conf.json')) as { version: string };
    const cargo = read('src-tauri/Cargo.toml');
    const cargoVer = cargo.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];

    expect(cargoVer).toBeTruthy();
    expect(pkg.version).toBe(cargoVer);
    expect(tauri.version).toBe(cargoVer);
  });
});
