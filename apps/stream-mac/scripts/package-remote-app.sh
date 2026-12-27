#!/bin/bash
# Wraps the LobeHubRemote executable into an app bundle: the template every per-Mac viewer app is
# generated from. Usage: package-remote-app.sh <out dir> [debug|release]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:?out dir}"
CONFIG="${2:-debug}"
swift build --package-path "$ROOT" -c "$CONFIG" --product LobeHubRemote >/dev/null
APP="$OUT/LobeHub Remote.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$ROOT/.build/$CONFIG/LobeHubRemote" "$APP/Contents/MacOS/LobeHubRemote"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>LobeHubRemote</string>
  <key>CFBundleIdentifier</key><string>com.lobehub.remote.template</string>
  <key>CFBundleName</key><string>LobeHub Remote</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.2</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LHTemplateVersion</key><string>1</string>
</dict>
</plist>
PLIST
codesign --force --sign - "$APP" >/dev/null 2>&1
echo "$APP"
