# AirCursor Engineering & PR Rules

## Pull Request & Screenshot Workflow (Mandatory)
1. **Every new feature or UI change goes through a Pull Request**:
   - Create a dedicated branch (`feat/<slug>` or `fix/<slug>`) from `main` instead of committing new features straight to `main`.
   - Open a GitHub Pull Request against `main` (`gh pr create`).
2. **Every PR description must directly embed screenshots of the new feature**:
   - Capture real rendered screenshots demonstrating the feature (Light and Dark modes when visual UI changes).
   - Push the screenshots to the dedicated orphan `pr-assets` branch under `<pr-slug>/<name>.png` (so `main` git history stays free of binary image bloat), and embed them directly in the PR body via raw GitHub URLs:
     `![Description](https://raw.githubusercontent.com/leeclouddragon/air-cursor/pr-assets/<pr-slug>/<name>.png)`
   - Never link local `/Users/...` paths or leave screenshot placeholders in a PR description.

## Quality & Design-System Gates
Before opening or updating a PR, all of the following must pass with 0 errors (and are enforced automatically by `ci.yml` and `pr-guard.yml`):
- `bun run check` (all `scripts/ui-lint.ts` design-system rules + `tsc --noEmit`)
- `bun test`
- `bun run build` (total `dist/assets/*.js` must stay under the 220 KB raw JS CI budget)
- `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D clippy::correctness -D clippy::suspicious -D clippy::perf`
- `cargo test --manifest-path src-tauri/Cargo.toml --locked`

## Visual Craft Benchmarks
- Benchmark exclusively against Cursor, Codex Desktop, and Antigravity: flush-left editorial typography, zero traffic-light status dots in the conversation stream, 3-tier `12 / 14 / 16px` monochrome icons (`1.35` / `1.65` stroke), hairline changed-files rows, `.shimmer-text` for active states, and clean hidden power inside the single floating composer capsule (`@` mentions, `/` commands + local Skills, queued follow-ups, execution mode, image thumbnails + lightbox).
- Whenever a new visual standard is established, codify it as an enforceable rule + regression test in `scripts/ui-lint.ts` and `scripts/ui-lint.test.ts`.
