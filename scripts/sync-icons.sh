#!/usr/bin/env bash
# Regenerate all Tauri / macOS App Icons from a 1024x1024 master SVG.
# Usage: ./scripts/sync-icons.sh [path/to/02-Air-Cursor-Balanced.svg]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC_SVG="${1:-$ROOT/src-tauri/icons/icon.svg}"
ICONS_DIR="$ROOT/src-tauri/icons"

if [[ ! -f "$SRC_SVG" ]]; then
  echo "Source SVG not found: $SRC_SVG" >&2
  exit 1
fi

if [[ "$(cd "$(dirname "$SRC_SVG")" && pwd)/$(basename "$SRC_SVG")" != "$ICONS_DIR/icon.svg" ]]; then
  cp "$SRC_SVG" "$ICONS_DIR/icon.svg"
fi

# Rasterize 1024x1024 master PNG (prefers rsvg-convert, falls back to sharp or qlmanage)
if command -v rsvg-convert >/dev/null 2>&1; then
  rsvg-convert -w 1024 -h 1024 "$ICONS_DIR/icon.svg" -o "$ICONS_DIR/icon.png"
elif [[ -d "$ROOT/../air-cursor-web/node_modules/sharp" ]]; then
  (cd "$ROOT/../air-cursor-web" && bun -e "
    import sharp from 'sharp';
    await sharp('$ICONS_DIR/icon.svg', { density: 300 }).resize(1024, 1024).png().toFile('$ICONS_DIR/icon.png');
  ")
else
  echo "Install librsvg (brew install librsvg) or keep air-cursor-web/node_modules/sharp available." >&2
  exit 1
fi

sips -z 256 256 "$ICONS_DIR/icon.png" --out "$ICONS_DIR/128x128@2x.png" >/dev/null
sips -z 128 128 "$ICONS_DIR/icon.png" --out "$ICONS_DIR/128x128.png" >/dev/null
sips -z 32 32   "$ICONS_DIR/icon.png" --out "$ICONS_DIR/32x32.png" >/dev/null

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
ICONSET="$TMP_DIR/AirCursor.iconset"
mkdir -p "$ICONSET"

sips -z 16 16   "$ICONS_DIR/icon.png" --out "$ICONSET/icon_16x16.png" >/dev/null
sips -z 32 32   "$ICONS_DIR/icon.png" --out "$ICONSET/icon_16x16@2x.png" >/dev/null
sips -z 32 32   "$ICONS_DIR/icon.png" --out "$ICONSET/icon_32x32.png" >/dev/null
sips -z 64 64   "$ICONS_DIR/icon.png" --out "$ICONSET/icon_32x32@2x.png" >/dev/null
sips -z 128 128 "$ICONS_DIR/icon.png" --out "$ICONSET/icon_128x128.png" >/dev/null
sips -z 256 256 "$ICONS_DIR/icon.png" --out "$ICONSET/icon_128x128@2x.png" >/dev/null
sips -z 256 256 "$ICONS_DIR/icon.png" --out "$ICONSET/icon_256x256.png" >/dev/null
sips -z 512 512 "$ICONS_DIR/icon.png" --out "$ICONSET/icon_256x256@2x.png" >/dev/null
sips -z 512 512 "$ICONS_DIR/icon.png" --out "$ICONSET/icon_512x512.png" >/dev/null
cp "$ICONS_DIR/icon.png" "$ICONSET/icon_512x512@2x.png"

iconutil -c icns "$ICONSET" -o "$ICONS_DIR/icon.icns"

if [[ -d "$ROOT/AirCursor.app/Contents/Resources" ]]; then
  cp "$ICONS_DIR/icon.icns" "$ROOT/AirCursor.app/Contents/Resources/icon.icns"
  cp "$ICONS_DIR/icon.png" "$ROOT/AirCursor.app/Contents/Resources/icon.png"
fi

echo "Synced AirCursor desktop icons from $SRC_SVG"
