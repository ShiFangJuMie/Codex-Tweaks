#!/bin/zsh

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
PACKAGE_ROOT="$PROJECT_ROOT/macos"
PACKAGE_JSON="$PROJECT_ROOT/package.json"
OUTPUT_ROOT="${CODEX_TWEAKS_OUTPUT_DIR:-$PROJECT_ROOT/dist}"
NODE_EXECUTABLE="${CODEX_TWEAKS_NODE_BINARY:-$(node -p 'process.execPath')}"
VERSION="$(node -p "JSON.parse(require('node:fs').readFileSync('$PACKAGE_JSON', 'utf8')).version")"
ARCHITECTURE="$(uname -m)"
BUILD_NUMBER="${CODEX_TWEAKS_BUILD_NUMBER:-1}"
BUILD_ROOT="$PROJECT_ROOT/.build-cache/macos-package-$VERSION-$ARCHITECTURE-$$"
SWIFT_BUILD_ROOT="$BUILD_ROOT/swift"
APP_PATH="$BUILD_ROOT/Codex Tweaks.app"
APP_CONTENTS="$APP_PATH/Contents"
APP_EXECUTABLE="$APP_CONTENTS/MacOS/CodexTweaks"
APP_RESOURCES="$APP_CONTENTS/Resources"
APP_HELPERS="$APP_CONTENTS/Helpers"
RUNTIME_ROOT="$APP_RESOURCES/runtime"
EMBEDDED_NODE="$APP_HELPERS/node"
DMG_STAGE="$BUILD_ROOT/dmg"
DMG_PATH="$OUTPUT_ROOT/Codex-Tweaks-$VERSION-macos-$ARCHITECTURE.dmg"
NODE_VERSION="$("$NODE_EXECUTABLE" -p 'process.versions.node')"
PINNED_NODE_VERSION="$(tr -d '[:space:]' < "$PACKAGE_ROOT/NODE_VERSION")"
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_REMAINDER="${NODE_VERSION#*.}"
NODE_MINOR="${NODE_REMAINDER%%.*}"
NODE_INSTALL_ROOT="$(cd "$(dirname "$NODE_EXECUTABLE")/.." && pwd -P)"
NODE_LICENSE="${CODEX_TWEAKS_NODE_LICENSE:-$NODE_INSTALL_ROOT/LICENSE}"
SKIP_DMG="${CODEX_TWEAKS_SKIP_DMG:-0}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  print -u2 -- "Codex Tweaks DMG 只能在 macOS 上构建。"
  exit 1
fi

if [[ ! -x "$NODE_EXECUTABLE" ]]; then
  print -u2 -- "Node.js 可执行文件不存在：$NODE_EXECUTABLE"
  exit 1
fi

if (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 18) )); then
  print -u2 -- "构建需要 Node.js 22.18 或更高版本，当前为 $NODE_VERSION。"
  exit 1
fi

if [[ "$NODE_VERSION" != "$PINNED_NODE_VERSION" && "${CODEX_TWEAKS_ALLOW_UNPINNED_NODE:-0}" != "1" ]]; then
  print -u2 -- "为保证 GitHub 产物可复现，DMG 必须使用 Node.js $PINNED_NODE_VERSION，当前为 $NODE_VERSION。"
  print -u2 -- "仅本地试验时可设置 CODEX_TWEAKS_ALLOW_UNPINNED_NODE=1 跳过此检查。"
  exit 1
fi

if [[ ! -r "$NODE_LICENSE" ]]; then
  print -u2 -- "找不到 Node.js 许可证：$NODE_LICENSE"
  print -u2 -- "请通过 CODEX_TWEAKS_NODE_LICENSE 指定与该 Node 二进制对应的 LICENSE。"
  exit 1
fi

if [[ "$SKIP_DMG" != "1" && -e "$DMG_PATH" ]]; then
  print -u2 -- "输出文件已存在，为避免覆盖请先移动它：$DMG_PATH"
  exit 1
fi

mkdir -p \
  "$BUILD_ROOT/clang-cache" \
  "$APP_CONTENTS/MacOS" \
  "$APP_HELPERS" \
  "$RUNTIME_ROOT/licenses" \
  "$DMG_STAGE" \
  "$OUTPUT_ROOT"

print -- "[1/6] 构建 SwiftUI 菜单栏应用"
CLANG_MODULE_CACHE_PATH="$BUILD_ROOT/clang-cache" \
  swift build \
    --disable-sandbox \
    --package-path "$PACKAGE_ROOT" \
    --scratch-path "$SWIFT_BUILD_ROOT" \
    -c release

SWIFT_BIN_DIRECTORY="$(
  CLANG_MODULE_CACHE_PATH="$BUILD_ROOT/clang-cache" \
    swift build \
      --disable-sandbox \
      --package-path "$PACKAGE_ROOT" \
      --scratch-path "$SWIFT_BUILD_ROOT" \
      -c release \
      --show-bin-path
)"

print -- "[2/6] 组装自包含应用"
/usr/bin/ditto "$SWIFT_BIN_DIRECTORY/CodexTweaks" "$APP_EXECUTABLE"
/usr/bin/ditto "$PACKAGE_ROOT/Info.plist" "$APP_CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$APP_CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" "$APP_CONTENTS/Info.plist"

/usr/bin/ditto "$NODE_EXECUTABLE" "$EMBEDDED_NODE"
/usr/bin/ditto "$PROJECT_ROOT/src" "$RUNTIME_ROOT/src"
/usr/bin/ditto "$PACKAGE_JSON" "$RUNTIME_ROOT/package.json"
/usr/bin/ditto "$PROJECT_ROOT/LICENSE" "$RUNTIME_ROOT/LICENSE"
/usr/bin/ditto "$NODE_LICENSE" "$RUNTIME_ROOT/licenses/NODE_LICENSE"
"$PROJECT_ROOT/scripts/compile-macos-assets.sh" \
  "$APP_RESOURCES" \
  "$BUILD_ROOT/asset-info.plist"
chmod 755 "$APP_EXECUTABLE" "$EMBEDDED_NODE"

print -- "[3/6] 验证内置运行环境"
EMBEDDED_NODE_VERSION="$("$EMBEDDED_NODE" -p 'process.versions.node')"
EMBEDDED_NODE_ARCH="$("$EMBEDDED_NODE" -p 'process.arch')"
if [[ "$EMBEDDED_NODE_VERSION" != "$NODE_VERSION" ]]; then
  print -u2 -- "内置 Node.js 版本验证失败。"
  exit 1
fi
ARCHITECTURE_MATCHES=false
if [[ "$EMBEDDED_NODE_ARCH" == "$ARCHITECTURE" ]]; then
  ARCHITECTURE_MATCHES=true
elif [[ "$ARCHITECTURE" == "x86_64" && "$EMBEDDED_NODE_ARCH" == "x64" ]]; then
  ARCHITECTURE_MATCHES=true
fi
if [[ "$ARCHITECTURE_MATCHES" != "true" ]]; then
  print -u2 -- "内置 Node.js 架构 $EMBEDDED_NODE_ARCH 与构建机 $ARCHITECTURE 不匹配。"
  exit 1
fi
while IFS= read -r DEPENDENCY; do
  case "$DEPENDENCY" in
    /System/*|/usr/lib/*) ;;
    *)
      print -u2 -- "内置 Node.js 依赖了目标 Mac 上可能不存在的动态库：$DEPENDENCY"
      print -u2 -- "请使用 nodejs.org 官方 macOS 二进制构建 DMG。"
      exit 1
      ;;
  esac
done < <(/usr/bin/otool -L "$EMBEDDED_NODE" | /usr/bin/tail -n +2 | /usr/bin/awk '{print $1}')
"$EMBEDDED_NODE" --check "$RUNTIME_ROOT/src/injected/index.js"

print -- "[4/6] 执行无需证书的 ad-hoc 签名"
/usr/bin/codesign --force --sign - --timestamp=none "$EMBEDDED_NODE"
/usr/bin/codesign --force --sign - --timestamp=none "$APP_EXECUTABLE"
/usr/bin/codesign \
  --force \
  --sign - \
  --timestamp=none \
  --identifier io.github.codex-tweaks.app \
  --requirements '=designated => identifier "io.github.codex-tweaks.app"' \
  "$APP_PATH"
/usr/bin/codesign --verify --deep --strict "$APP_PATH"

if [[ "$SKIP_DMG" == "1" ]]; then
  print -- "[5/6] 已按要求跳过 DMG 创建"
  print -- "[6/6] 完成"
  print -- "应用：$APP_PATH"
  exit 0
fi

print -- "[5/6] 创建 DMG"
/usr/bin/ditto "$APP_PATH" "$DMG_STAGE/Codex Tweaks.app"
/usr/bin/ditto "$PACKAGE_ROOT/UnsignedDistributionNotice.txt" "$DMG_STAGE/首次打开说明.txt"
/bin/ln -s /Applications "$DMG_STAGE/Applications"
/usr/bin/hdiutil create \
  -volname "Codex Tweaks" \
  -srcfolder "$DMG_STAGE" \
  -format UDZO \
  "$DMG_PATH"

print -- "[6/6] 完成"
/usr/bin/shasum -a 256 "$DMG_PATH"
print -- "DMG：$DMG_PATH"
print -- "说明：该产物使用 ad-hoc 签名，不需要 Apple 开发者账号或签名证书。"
