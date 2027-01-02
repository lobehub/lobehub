#!/bin/bash
# Builds the two apps LobeHub.app carries in Contents/Helpers:
#   LobeHub Stream.app  the streaming helper, started by LobeHub and outliving an update or relaunch
#   LobeHub Remote.app  the viewer, and the template every per-Mac viewer app is generated from
# Usage: package-apps.sh <out dir> [--config debug|release] [--version X.Y.Z] [--bundle-prefix id]
#                        [--sign <identity>] [--test-hooks]
# --test-hooks builds in what end-to-end runs drive the viewer through (a click without the pointer);
# never for a build that ships.
# Without --sign both are signed ad hoc; electron-builder signs them again with the app's identity.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:?out dir}"; shift
CONFIG=release; VERSION=1.0.0; PREFIX=com.lobehub.lobehub-desktop; IDENTITY=-; FLAGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --config) CONFIG="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --bundle-prefix) PREFIX="$2"; shift 2 ;;
    --sign) IDENTITY="$2"; shift 2 ;;
    --test-hooks) FLAGS=(-Xswiftc -DLOBEHUB_TEST_HOOKS); shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

bash "$ROOT/scripts/build-libdatachannel.sh" >/dev/null
bash "$ROOT/scripts/build-freerdp.sh" >/dev/null
swift build --package-path "$ROOT" -c "$CONFIG" ${FLAGS[@]+"${FLAGS[@]}"} --product LobeHubStreamHelper >/dev/null
swift build --package-path "$ROOT" -c "$CONFIG" ${FLAGS[@]+"${FLAGS[@]}"} --product LobeHubRemote >/dev/null
BIN="$(swift build --package-path "$ROOT" -c "$CONFIG" ${FLAGS[@]+"${FLAGS[@]}"} --show-bin-path)"
# lobehub-drop, the drop helper the Electron publisher uses too, rides in the helper's bundle.
clang++ -std=c++17 -fobjc-arc -mmacosx-version-min=14.2 -framework AppKit -framework Foundation \
  -framework ApplicationServices -framework CoreGraphics \
  "$ROOT/../../packages/mac-media/tools/DropHelper.mm" -o "$BIN/lobehub-drop"
# Swift Build records the deployment target as the SDK the products were linked against, and AppKit
# treats an app linked before macOS 26 as an old one: its title bar buttons are drawn flat, not as
# glass. Record the SDK they were built with.
SDK_VERSION="$(xcrun --sdk macosx --show-sdk-version)"
for product in LobeHubStreamHelper LobeHubRemote; do
  vtool -set-build-version macos 14.2 "$SDK_VERSION" -replace -output "$BIN/$product" "$BIN/$product"
done

# bundle <app name> <executable> <built product> <bundle id> <extra plist keys> [<more executables>]
bundle() {
  local app="$OUT/$1.app"
  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS"
  cp "$BIN/$3" "$app/Contents/MacOS/$2"
  for tool in ${6:-}; do
    cp "$BIN/$tool" "$app/Contents/MacOS/$tool"
    # Nested code is signed before the bundle around it.
    if [ "$IDENTITY" = "-" ]; then codesign --force --sign - "$app/Contents/MacOS/$tool" >/dev/null 2>&1
    else codesign --force --options runtime --timestamp --sign "$IDENTITY" "$app/Contents/MacOS/$tool" >/dev/null; fi
  done
  cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>$2</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIconName</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>$4</string>
  <key>CFBundleName</key><string>$1</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>14.2</string>
  <key>NSHighResolutionCapable</key><true/>
$5
</dict>
</plist>
PLIST
  # Their icon (Resources/AppIcon.icon, compiled by build-icon.sh): Assets.car on macOS 26, the .icns before.
  mkdir -p "$app/Contents/Resources"
  cp "$ROOT/Resources/AppIcon/Assets.car" "$ROOT/Resources/AppIcon/AppIcon.icns" "$app/Contents/Resources/"
  if [ "$1" = "LobeHub Remote" ]; then
    cp "$ROOT/vendor/freerdp/LICENSE" "$app/Contents/Resources/FreeRDP-LICENSE"
  fi
  # The viewer and the helper's permissions window say what LobeHub says, in its languages (ViewerStrings).
  if [ "$1" = "LobeHub Remote" ] || [ "$1" = "LobeHub Stream" ]; then
    mkdir -p "$app/Contents/Resources/locales"
    for dir in "$ROOT/../../locales"/*/; do
      [ -f "$dir/device.json" ] && cp "$dir/device.json" "$app/Contents/Resources/locales/$(basename "$dir").json"
    done
  fi
  if [ "$IDENTITY" = "-" ]; then
    codesign --force --sign - "$app" >/dev/null 2>&1
  else
    codesign --force --options runtime --timestamp --sign "$IDENTITY" "$app" >/dev/null
  fi
  echo "$app"
}

bundle "LobeHub Stream" "LobeHub Stream" LobeHubStreamHelper "$PREFIX.stream-helper" \
'  <key>LSUIElement</key><true/>
  <key>NSLocalNetworkUsageDescription</key><string>LobeHub streams this Mac to your other Macs on the same network.</string>
  <key>NSAudioCaptureUsageDescription</key><string>LobeHub sends the sound of this Mac to the Mac viewing it.</string>' \
lobehub-drop
# Viewer apps made from an older viewer are made again: the template's version is its binary's and its icon's.
TEMPLATE_VERSION="$(cat "$BIN/LobeHubRemote" "$ROOT/Resources/AppIcon/Assets.car" | shasum -a 256 | cut -c1-16)"
bundle "LobeHub Remote" LobeHubRemote LobeHubRemote "$PREFIX.remote" \
"  <key>NSLocalNetworkUsageDescription</key><string>LobeHub shows your other Macs on the same network.</string>
  <key>LHTemplateVersion</key><string>$TEMPLATE_VERSION</string>"
