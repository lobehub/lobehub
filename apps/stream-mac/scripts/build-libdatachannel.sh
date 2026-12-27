#!/bin/bash
# Builds libdatachannel at the version the legacy Electron path pins through node-datachannel
# (apps/desktop/node_modules/node-datachannel/CMakeLists.txt), so both ends speak the same stack.
# Output: vendor/libdatachannel/{include,lib}. Idempotent: skips when the pinned build is present.
set -euo pipefail
VERSION="v0.24.6"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/vendor/libdatachannel"
SRC="$ROOT/vendor/src/libdatachannel-$VERSION"
if [ -f "$OUT/VERSION" ] && [ "$(cat "$OUT/VERSION")" = "$VERSION" ]; then
  echo "libdatachannel $VERSION already built"; exit 0
fi
OPENSSL="${OPENSSL_ROOT_DIR:-$(brew --prefix openssl@3 2>/dev/null || true)}"
[ -d "$OPENSSL/include" ] || OPENSSL="$(brew --prefix openssl@4 2>/dev/null || true)"
[ -d "$OPENSSL/include" ] || { echo "OpenSSL not found: brew install openssl@3, or set OPENSSL_ROOT_DIR" >&2; exit 1; }
if [ ! -d "$SRC" ]; then
  git clone --quiet --depth 1 --branch "$VERSION" --recurse-submodules --shallow-submodules \
    https://github.com/paullouisageneau/libdatachannel.git "$SRC"
fi
cmake -S "$SRC" -B "$SRC/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DNO_EXAMPLES=ON -DNO_TESTS=ON \
  -DNO_WEBSOCKET=ON -DCMAKE_OSX_DEPLOYMENT_TARGET=14.2 -DOPENSSL_ROOT_DIR="$OPENSSL" \
  -DCMAKE_INSTALL_PREFIX="$OUT" -DCMAKE_INSTALL_NAME_DIR="$OUT/lib" >/dev/null
cmake --build "$SRC/build" >/dev/null
cmake --install "$SRC/build" >/dev/null
echo "$VERSION" > "$OUT/VERSION"
echo "libdatachannel $VERSION -> $OUT"
