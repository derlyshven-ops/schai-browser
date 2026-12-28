#!/usr/bin/env bash
#
# Schai Desktop — сборка установочного .dmg для macOS.
#
#   bash scripts/build-mac.sh              # под процессор этого Мака (быстро)
#   bash scripts/build-mac.sh --universal  # Intel + Apple Silicon в одном файле
#   bash scripts/build-mac.sh --x64        # только Intel
#   bash scripts/build-mac.sh --arm64      # только Apple Silicon
#
# Сборка идёт в локальном кэше macOS, отдельно от синхронизируемых папок.

set -euo pipefail

# ---------------------------------------------------------------- utils ----
BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'
YELLOW=$'\033[33m'; BLUE=$'\033[34m'; NC=$'\033[0m'

step() { printf '\n%s==>%s %s%s%s\n' "$BLUE" "$NC" "$BOLD" "$1" "$NC"; }
info() { printf '    %s\n' "$1"; }
warn() { printf '%s[!]%s %s\n' "$YELLOW" "$NC" "$1"; }
die()  { printf '\n%s[ошибка]%s %s\n\n' "$RED" "$NC" "$1" >&2; exit 1; }

# ------------------------------------------------------------- arguments ----
ARCH_MODE="native"
SKIP_INSTALL="no"
for arg in "$@"; do
  case "$arg" in
    --universal) ARCH_MODE="universal" ;;
    --x64|--intel) ARCH_MODE="x64" ;;
    --arm64|--apple-silicon) ARCH_MODE="arm64" ;;
    --skip-install) SKIP_INSTALL="yes" ;;
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Неизвестный аргумент: $arg" ;;
  esac
done

# ------------------------------------------------------------ preflight ----
step "Проверяю окружение"

[ "$(uname -s)" = "Darwin" ] || die "Этот скрипт нужно запускать на macOS."

if ! command -v node >/dev/null 2>&1; then
  die "Не найден Node.js.
    Установите его одним из способов и запустите скрипт снова:
      • https://nodejs.org — скачать установщик LTS
      • или в Терминале:  brew install node"
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] || die "Нужен Node.js 22.13 или новее (сейчас $(node -v))."

command -v npm      >/dev/null 2>&1 || die "Не найден npm (переустановите Node.js)."
command -v codesign >/dev/null 2>&1 || die "Не найден codesign. Выполните: xcode-select --install"
command -v hdiutil  >/dev/null 2>&1 || die "Не найден hdiutil (штатная утилита macOS)."

case "$ARCH_MODE" in
  native)
    if [ "$(uname -m)" = "arm64" ]; then ARCH="arm64"; else ARCH="x64"; fi
    info "Процессор Мака: $(uname -m) → собираю $ARCH" ;;
  universal) ARCH="universal"; info "Режим: universal (Intel + Apple Silicon)" ;;
  *)         ARCH="$ARCH_MODE"; info "Режим: $ARCH (задан вручную)" ;;
esac

info "Node.js $(node -v), npm $(npm -v)"

# ---------------------------------------------------------------- paths ----
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WORKTREE_ID="$(printf '%s' "$PROJECT_DIR" | shasum -a 256 | cut -c1-16)"
WORK_DIR="$HOME/Library/Caches/SchaiBrowserBuild/$WORKTREE_ID"
OUT_DIR="$PROJECT_DIR/dist-mac"

VERSION="$(node -p "require('$PROJECT_DIR/package.json').version")"
[ -n "$VERSION" ] || die "Не удалось прочитать версию из package.json"

info "Проект:  $PROJECT_DIR"
info "Версия:  $VERSION"
info "Сборка:  $WORK_DIR"

[ -f "$PROJECT_DIR/electron-builder.mac.yml" ] || die "Нет файла electron-builder.mac.yml в корне проекта."
[ -f "$PROJECT_DIR/build/icon.icns" ]          || die "Нет файла build/icon.icns."

# ------------------------------------------------- copy sources to workdir ----
step "Копирую исходники в рабочую папку"

mkdir -p "$WORK_DIR"
rsync -a --delete \
  --exclude '.git/' \
  --exclude '.win-build/' \
  --exclude 'dist-win/' \
  --exclude '.mac-build/' \
  --exclude '.dev-profile/' \
  --exclude 'node_modules/' \
  --exclude 'app/' \
  --exclude 'out-build*/' \
  --exclude 'out-upd*/' \
  --exclude 'release/' \
  --exclude 'publish/' \
  --exclude 'dist-mac/' \
  --exclude 'secrets/' \
  --exclude '*.exe' \
  --exclude '.DS_Store' \
  "$PROJECT_DIR"/ "$WORK_DIR"/

info "Скопировано: $(du -sh "$WORK_DIR" | cut -f1)"

cd "$WORK_DIR"
if [[ ! -f build/engines.json || ! -f build/engines.tar.gz ]]; then
  node scripts/build-engines.js
fi

# ------------------------------------------------------------- install ----
if [ "$SKIP_INSTALL" = "yes" ] && [ -d node_modules ]; then
  step "Пропускаю установку зависимостей (--skip-install)"
else
  step "Устанавливаю зависимости под macOS"
  info "Первый запуск занимает несколько минут — качается Electron и mac-бинарники."
  npm ci --ignore-scripts --no-audit --no-fund --loglevel=warn
fi

# --------------------------------------------------------------- build ----
step "Собираю приложение (electron-builder)"

# Build the Accessibility helper for the same architectures as the app.
SDK_PATH="$(xcrun --sdk macosx --show-sdk-path)"
case "$ARCH" in
  universal)
    xcrun swiftc -O -sdk "$SDK_PATH" -target arm64-apple-macosx11.0 native/macos-ui.swift -o build/schai-macos-ui-arm64
    xcrun swiftc -O -sdk "$SDK_PATH" -target x86_64-apple-macosx11.0 native/macos-ui.swift -o build/schai-macos-ui-x64
    xcrun lipo -create build/schai-macos-ui-arm64 build/schai-macos-ui-x64 -output build/schai-macos-ui
    ;;
  arm64) xcrun swiftc -O -sdk "$SDK_PATH" -target arm64-apple-macosx11.0 native/macos-ui.swift -o build/schai-macos-ui ;;
  x64) xcrun swiftc -O -sdk "$SDK_PATH" -target x86_64-apple-macosx11.0 native/macos-ui.swift -o build/schai-macos-ui ;;
esac

BUILD_FLAGS=(--mac --config electron-builder.mac.yml)
case "$ARCH" in
  universal) BUILD_FLAGS+=(--universal) ;;
  arm64)     BUILD_FLAGS+=(--arm64) ;;
  x64)       BUILD_FLAGS+=(--x64) ;;
esac

export CSC_IDENTITY_AUTO_DISCOVERY=false   # не искать сертификаты в связке ключей
export ELECTRON_BUILDER_ALLOW_UNRESOLVED_DEPENDENCIES=true

chmod +x node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper
npx --no-install electron-builder "${BUILD_FLAGS[@]}"

case "$ARCH" in
  x64) APP_PATH="$WORK_DIR/out-build-mac/mac/Schai.app" ;;
  *)   APP_PATH="$WORK_DIR/out-build-mac/mac-$ARCH/Schai.app" ;;
esac
[ -d "$APP_PATH" ] || die "electron-builder отработал, но Schai.app не найден в out-build-mac/"
info "Собрано: $APP_PATH"

# ---------------------------------------------------------------- sign ----
step "Подписываю приложение (ad-hoc)"
info "Без платного Apple Developer ID. На Apple Silicon подпись обязательна,"
info "иначе macOS откажется запускать приложение."

xattr -cr "$APP_PATH"
xattr -r -d com.apple.FinderInfo "$APP_PATH" 2>/dev/null || true
codesign --force --deep --sign - --timestamp=none "$APP_PATH"
step "Включаю Blender для локального экспорта MP4"
node scripts/prepare-director-runtime.js "$APP_PATH/Contents/Resources" "$ARCH"
# Preserve Blender Foundation's nested signature.
codesign --force --sign - --timestamp=none "$APP_PATH"
codesign --verify --deep --strict "$APP_PATH"
info "Подпись валидна."

# ----------------------------------------------------------------- dmg ----
step "Собираю .dmg"

DMG_NAME="Schai-${VERSION}-mac-${ARCH}.dmg"
STAGE="$WORK_DIR/.dmg-stage"
rm -rf "$STAGE"; mkdir -p "$STAGE"

cp -R "$APP_PATH" "$STAGE/Schai.app"
ln -s /Applications "$STAGE/Applications"

xattr -cr "$STAGE" 2>/dev/null || true

mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR/$DMG_NAME"

hdiutil create \
  -volname "Schai $VERSION" \
  -srcfolder "$STAGE" \
  -fs HFS+ \
  -format UDZO \
  -imagekey zlib-level=9 \
  -ov -quiet \
  "$OUT_DIR/$DMG_NAME"

rm -rf "$STAGE"

DMG_SIZE="$(du -h "$OUT_DIR/$DMG_NAME" | cut -f1)"

# --------------------------------------------------------------- zip ----
step "Собираю .zip для автообновления"
ZIP_NAME="Schai-${VERSION}-mac-${ARCH}.zip"
rm -f "$OUT_DIR/$ZIP_NAME"
# --keepParent: в корне архива лежит Schai.app (его ищет findPayload у 0.45.18+).
ditto -c -k --keepParent --sequesterRsrc --norsrc "$APP_PATH" "$OUT_DIR/$ZIP_NAME"
python3 - "$OUT_DIR/$ZIP_NAME" <<'PY' || die "В zip нет Schai.app в корне (findPayload не найдёт пакет)."
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = z.namelist()
ok = any(n == "Schai.app/Contents/Info.plist" or n.startswith("Schai.app/Contents/") for n in names)
if not ok:
    raise SystemExit("zip layout: " + ", ".join(names[:12]))
print("zip layout OK: Schai.app at archive root")
PY
ZIP_SIZE="$(du -h "$OUT_DIR/$ZIP_NAME" | cut -f1)"
info "ZIP: $OUT_DIR/$ZIP_NAME ($ZIP_SIZE)"

# --------------------------------------------------------------- done ----
printf '\n%s================================================================%s\n' "$GREEN" "$NC"
printf '%s  Готово!%s  %s  (%s)\n' "$GREEN$BOLD" "$NC" "$DMG_NAME" "$DMG_SIZE"
printf '%s================================================================%s\n\n' "$GREEN" "$NC"
printf '  Файлы:\n    %s  (%s)\n    %s  (%s)\n\n' "$OUT_DIR/$DMG_NAME" "$DMG_SIZE" "$OUT_DIR/$ZIP_NAME" "$ZIP_SIZE"
printf '  Установка:\n'
printf '    1. Откройте .dmg двойным щелчком\n'
printf '    2. Перетащите Schai в «Программы» (Applications).\n'
printf '    Документация Apple о первом открытии: https://support.apple.com/102445\n'
