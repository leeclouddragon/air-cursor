## What Changed
- 

## Screenshots
<!-- Required by PR Policy Guard whenever UI files (`src/`, `public/`, `index.html`, `src-tauri/icons/`) change.
     Upload PNGs to the orphan `pr-assets` branch and embed raw GitHub URLs below.
     Never link local `/Users/...` paths. Add the `skip-screenshots` label only for non-visual refactors. -->

## Verification
- [ ] `bun run check` (`scripts/ui-lint.ts` + `tsc --noEmit`)
- [ ] `bun test`
- [ ] `bun run build` (`dist/assets/*.js` <= 220 KB raw JS)
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D clippy::correctness -D clippy::suspicious -D clippy::perf`
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --locked`
