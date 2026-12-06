# AirCursor Brand & Icon Spec

## Source Icon
- Canonical desktop source: [`src-tauri/icons/icon.svg`](../src-tauri/icons/icon.svg) (`02-Air-Cursor-Balanced.svg`, `1024×1024`)
- Dev/web favicon (tightly cropped, no white baseplate): [`public/icon.svg`](../public/icon.svg)

## Updating Desktop Icons
When replacing the master icon SVG, run:

```bash
./scripts/sync-icons.sh /path/to/new-icon.svg
```

This regenerates:
- `src-tauri/icons/icon.png` (`1024×1024`)
- `src-tauri/icons/128x128@2x.png` (`256×256`)
- `src-tauri/icons/128x128.png` (`128×128`)
- `src-tauri/icons/32x32.png` (`32×32`)
- `src-tauri/icons/icon.icns` (full macOS `.iconset`)

## Usage Rules
- **macOS App / Dock / DMG (`824 / 1024` Apple HIG Grid)**:
  - Canvas is `1024×1024` with **`100px` transparent padding** on all four sides.
  - White squircle plate sits at **`x=100, y=100, width=824, height=824, rx=185.4`** (`80.5%` of canvas — matching Cursor's `80.1%` and Antigravity's `81.6%`). Never export a `100%` full-bleed `1024×1024` plate to `.icns`, or macOS Tahoe+ will shrink it inside an auto-generated tile ("Squircle Jail").
  - Inner Balanced hexagon + blade fills **`~74%`** of the `824px` squircle height (matching Cursor's `71.5%`).
- **Web / Docs / Small UI (< 48px)**: Strip the white baseplate and crop tightly to `viewBox="190 142 644 740"` (or square `142 142 740 740` for favicons). Never shrink the padded desktop squircle into a small navbar lockup.
- **Dark Surfaces**: Switch the blade facets to light platinum (`#FFFFFF → #CFD3DA`) and the isometric container walls to graphite (`#35373C / #5C5F66 / #46484E`) so contrast stays crisp.
- **Independence**: AirCursor is an independent MIT open-source project and is not affiliated with Anysphere (Cursor), OpenAI, Anthropic, or Google.
