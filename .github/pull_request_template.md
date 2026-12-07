## What Changed
- 

## Screenshots
<!-- Required by PR Policy Guard whenever UI files (`src/`, `public/`, `index.html`, `src-tauri/icons/`) change.
     Upload PNGs to the orphan `pr-assets` branch and embed raw GitHub URLs below.
     Never link local `/Users/...` paths. Add the `skip-screenshots` label only for non-visual refactors. -->

## Verification
- [ ] `bun run verify` (`ui-lint` + `svelte-check` + `tsc` + `bun test` / IPC contract + `<= 220 KB` JS budget + `cargo clippy -D warnings` + `--features custom-protocol` + `cargo test`)
- [ ] CI `Browser E2E Smoke (Chromium)` green (0 `pageerror`, 0 `console.error`, 0 overflow)
