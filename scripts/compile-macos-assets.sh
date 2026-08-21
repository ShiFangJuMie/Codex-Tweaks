#!/bin/zsh

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
ASSET_CATALOG="$PROJECT_ROOT/macos/Assets.xcassets"
OUTPUT_DIRECTORY="${1:-}"
PARTIAL_INFO_PLIST="${2:-}"

if [[ -z "$OUTPUT_DIRECTORY" || -z "$PARTIAL_INFO_PLIST" ]]; then
  print -u2 -- "用法：compile-macos-assets.sh <Resources目录> <partial-info.plist>"
  exit 2
fi

mkdir -p "$OUTPUT_DIRECTORY" "$(dirname "$PARTIAL_INFO_PLIST")"

xcrun actool "$ASSET_CATALOG" \
  --compile "$OUTPUT_DIRECTORY" \
  --platform macosx \
  --minimum-deployment-target 13.5 \
  --app-icon AppIcon \
  --output-partial-info-plist "$PARTIAL_INFO_PLIST" \
  --warnings \
  --notices \
  >/dev/null

if [[ ! -r "$OUTPUT_DIRECTORY/AppIcon.icns" || ! -r "$OUTPUT_DIRECTORY/Assets.car" ]]; then
  print -u2 -- "macOS 图标资源编译不完整。"
  exit 1
fi
