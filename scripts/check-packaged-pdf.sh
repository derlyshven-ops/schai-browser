#!/usr/bin/env bash
# Проверка собранного приложения: pdfjs загружается из app.asar.unpacked и читает кириллицу.
#   bash scripts/check-packaged-pdf.sh
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKTREE_ID="$(printf '%s' "$ROOT" | shasum -a 256 | cut -c1-16)"
APP="${1:-$HOME/Library/Caches/SchaiBrowserBuild/$WORKTREE_ID/out-build-mac/mac-arm64/Schai.app}"
BIN="$APP/Contents/MacOS/Schai"
RES="$APP/Contents/Resources"
[ -x "$BIN" ] || { echo "нет сборки: $APP"; exit 1; }
[ -d "$RES/app.asar.unpacked/node_modules/pdfjs-dist" ] || { echo "pdfjs-dist не распакован из asar"; exit 1; }
ELECTRON_RUN_AS_NODE=1 "$BIN" -e "
const dr = require(process.argv[1] + '/app.asar/electron/agent/document-reader.js');
dr.readDocumentFile(process.argv[2]).then((r) => {
  const t = String(r.text || '');
  const ok = !r.pdfjsError && /Ромашка/.test(t) && /Казань/.test(t);
  console.log((ok ? 'OK' : 'FAIL') + ' packaged pdf: ' + t.replace(/\s+/g, ' ').slice(0, 90) + (r.pdfjsError ? ' | pdfjsError: ' + r.pdfjsError : ''));
  process.exit(ok ? 0 : 1);
}).catch((e) => { console.log('FAIL packaged pdf: ' + e.message); process.exit(1); });
" "$RES" "$ROOT/scripts/nightly/fixtures/cyrillic.pdf"
