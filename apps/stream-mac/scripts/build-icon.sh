#!/bin/bash
# Compiles Resources/AppIcon.icon (Icon Composer: layers, glass and shadow) into the Assets.car and
# AppIcon.icns that package-apps.sh puts into LobeHub Remote.app and LobeHub Stream.app. Run after
# changing the .icon and commit both outputs: packaging does not need Xcode's actool.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/Resources/AppIcon"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
xcrun actool "$ROOT/Resources/AppIcon.icon" --compile "$WORK" --output-format human-readable-text --errors \
  --output-partial-info-plist "$WORK/partial.plist" --app-icon AppIcon --include-all-app-icons \
  --enable-on-demand-resources NO --development-region en --target-device mac \
  --minimum-deployment-target 14.2 --platform macosx >/dev/null
mkdir -p "$OUT"
cp "$WORK/Assets.car" "$WORK/AppIcon.icns" "$OUT/"
echo "$OUT"
