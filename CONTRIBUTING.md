# Contributing to AirCursor

AirCursor is an ultra-lightweight local multi-CLI agent console for macOS built with Svelte 5, TypeScript, Vite, and Tauri 2 (Rust).

## Local Development

```bash
bun install
bun run dev      # Frontend dev server with built-in offline mock engine (http://localhost:1420)
bun run build    # Production bundle
bun run app:build # Release Tauri desktop binary
```

## Pull Request Workflow

1. Branch from `main` using a descriptive branch name (`feat/<slug>`, `fix/<slug>`, `chore/<slug>`).
2. Use a **Conventional Commit** PR title (`feat:`, `fix:`, `perf:`, `refactor:`, `docs:`, `chore:`, `ci:`, `test:`), enforced automatically by `PR Policy Guard`.
3. **Screenshots are mandatory for UI changes**:
   - Push rendered PNG screenshots (Light and Dark modes for visual changes) to the dedicated orphan `pr-assets` branch under `<pr-slug>/<name>.png` so `main` stays free of binary bloat.
   - Embed them directly in the PR description via raw GitHub URLs:
     `![Description](https://raw.githubusercontent.com/leeclouddragon/air-cursor/pr-assets/<pr-slug>/<name>.png)`
   - Never link local `/Users/...` paths.

## Required Quality Gates

Before opening or updating a PR, run the single-command local = CI verifier:

```bash
bun run verify
```

Optionally install the fast (~4s) pre-push git hook once so lint, `svelte-check`, TypeScript, and IPC contract tests run automatically before every push:

```bash
./scripts/setup-hooks.sh
```

`bun run verify` runs the exact gates enforced in `.github/workflows/ci.yml`:
- `bun run check` (`scripts/ui-lint.ts` + `svelte-check` + `tsc --noEmit`)
- `bun test` (UI lint, Frontend ↔ Rust IPC contract, i18n EN/ZH parity, motion, markdown & helpers)
- `bun run build && bun run bundle:check` (`dist/assets/*.js` <= **220 KB** raw JS)
- `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings`
- `cargo check --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol`
- `cargo test --manifest-path src-tauri/Cargo.toml --locked`

Key constraints:
- Production raw JS bundle (`dist/assets/*.js`) must stay at or below **220 KB** (`225,280` bytes).
- Whenever a new visual or interaction standard is established, codify it in `scripts/ui-lint.ts` with regression coverage in `scripts/ui-lint.test.ts`.
