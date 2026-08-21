#!/bin/zsh

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
PACKAGE_ROOT="$PROJECT_ROOT/macos"
SCRATCH_ROOT="$PROJECT_ROOT/.build-cache/swift-dev"
CLANG_CACHE_ROOT="$PROJECT_ROOT/.build-cache/clang-dev"
DEV_APP_ROOT="$PROJECT_ROOT/.build-cache/macos-dev-app"
DEV_APP="$DEV_APP_ROOT/Codex Tweaks Dev.app"
DEV_APP_CONTENTS="$DEV_APP/Contents"
DEV_APP_EXECUTABLE="$DEV_APP_CONTENTS/MacOS/CodexTweaks"

if [[ "$(uname -s)" != "Darwin" ]]; then
  print -u2 -- "Codex Tweaks SwiftUI 开发模式只支持 macOS。"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  print -u2 -- "开发模式需要本机 Node.js 22.18 或更高版本。"
  exit 1
fi

NODE_EXECUTABLE="$(node -p 'process.execPath')"
NODE_VERSION="$("$NODE_EXECUTABLE" -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_REMAINDER="${NODE_VERSION#*.}"
NODE_MINOR="${NODE_REMAINDER%%.*}"

if (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 18) )); then
  print -u2 -- "开发模式需要 Node.js 22.18 或更高版本，当前为 $NODE_VERSION。"
  exit 1
fi

mkdir -p \
  "$SCRATCH_ROOT" \
  "$CLANG_CACHE_ROOT" \
  "$DEV_APP_CONTENTS/MacOS" \
  "$DEV_APP_CONTENTS/Resources"

export CODEX_TWEAKS_DEV_ROOT="$PROJECT_ROOT"
export CODEX_TWEAKS_DEV_NODE="$NODE_EXECUTABLE"
export CLANG_MODULE_CACHE_PATH="$CLANG_CACHE_ROOT"

print -- "Codex Tweaks 开发模式"
print -- "工作区：$PROJECT_ROOT"
print -- "Node.js：$NODE_VERSION"
print -- "提示：请先退出已安装的 Codex Tweaks 或旧 LaunchAgent，避免宿主竞争。"
print -- "TypeScript 修改会自动重新加载；SwiftUI 修改后请重新运行此命令。"

swift build \
  --disable-sandbox \
  --package-path "$PACKAGE_ROOT" \
  --scratch-path "$SCRATCH_ROOT"

SWIFT_BIN_DIRECTORY="$(
  swift build \
    --disable-sandbox \
    --package-path "$PACKAGE_ROOT" \
    --scratch-path "$SCRATCH_ROOT" \
    --show-bin-path
)"

/usr/bin/ditto "$SWIFT_BIN_DIRECTORY/CodexTweaks" "$DEV_APP_EXECUTABLE"
/usr/bin/ditto "$PACKAGE_ROOT/Info.plist" "$DEV_APP_CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Codex Tweaks Dev" "$DEV_APP_CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName Codex Tweaks Dev" "$DEV_APP_CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier io.github.codex-tweaks.dev" "$DEV_APP_CONTENTS/Info.plist"
"$PROJECT_ROOT/scripts/compile-macos-assets.sh" \
  "$DEV_APP_CONTENTS/Resources" \
  "$DEV_APP_ROOT/asset-info.plist"
chmod 755 "$DEV_APP_EXECUTABLE"
/usr/bin/codesign --force --sign - --timestamp=none "$DEV_APP"

print -- "开发应用：$DEV_APP"
exec "$DEV_APP_EXECUTABLE"
