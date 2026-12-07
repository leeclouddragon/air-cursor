#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
chmod +x "$ROOT/.githooks/pre-push"
git -C "$ROOT" config core.hooksPath .githooks
echo "Installed AirCursor git hooks (core.hooksPath = .githooks)."
echo "Every 'git push' will now run 'bun run check && bun test' automatically."
