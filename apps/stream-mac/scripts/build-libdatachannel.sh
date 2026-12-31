#!/bin/bash
# Builds libdatachannel at the version the legacy Electron path pins through node-datachannel
# (apps/desktop/node_modules/node-datachannel/CMakeLists.txt), so both ends speak the same stack.
# Static, with its dependencies (libjuice, libsrtp2, usrsctp) and OpenSSL, so the helper and the
# viewer app carry it inside them and run on a Mac without Homebrew.
# Output: vendor/libdatachannel/{include,lib}. Idempotent: skips when the pinned build is present.
set -euo pipefail
VERSION="v0.24.6"
# Upstream libjuice 3cfafa916 (in libjuice v1.7.6, libdatachannel v0.24.9): without it a TURN server
# that answers a retransmitted first Allocate twice makes libjuice give up the relay.
JUICE_PATCH="$(cd "$(dirname "$0")" && pwd)/libjuice-duplicate-401.patch"
STAMP="$VERSION-static-juice401"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/vendor/libdatachannel"
SRC="$ROOT/vendor/src/libdatachannel-$VERSION"
if [ -f "$OUT/VERSION" ] && [ "$(cat "$OUT/VERSION")" = "$STAMP" ]; then
  echo "libdatachannel $STAMP already built"; exit 0
fi
# Static OpenSSL: Homebrew's openssl@3 ships no .a; openssl@4 does.
OPENSSL="${OPENSSL_ROOT_DIR:-}"
for candidate in "$OPENSSL" "$(brew --prefix openssl@4 2>/dev/null || true)" "$(brew --prefix openssl@3 2>/dev/null || true)"; do
  if [ -n "$candidate" ] && [ -f "$candidate/lib/libssl.a" ]; then OPENSSL="$candidate"; break; fi
done
[ -f "$OPENSSL/lib/libssl.a" ] || { echo "Static OpenSSL not found: brew install openssl@4, or set OPENSSL_ROOT_DIR" >&2; exit 1; }
if [ ! -d "$SRC" ]; then
  git clone --quiet --depth 1 --branch "$VERSION" --recurse-submodules --shallow-submodules \
    https://github.com/paullouisageneau/libdatachannel.git "$SRC"
fi
# Already applied when it reverses cleanly (BSD patch -R would offer to apply it forward instead).
if ! git -C "$SRC/deps/libjuice" apply --check --reverse "$JUICE_PATCH" 2>/dev/null; then
  git -C "$SRC/deps/libjuice" apply "$JUICE_PATCH"
fi
BUILD="$SRC/build-static"
cmake -S "$SRC" -B "$BUILD" -G Ninja -DCMAKE_BUILD_TYPE=Release -DNO_EXAMPLES=ON -DNO_TESTS=ON \
  -DNO_WEBSOCKET=ON -DCMAKE_OSX_DEPLOYMENT_TARGET=14.2 -DOPENSSL_ROOT_DIR="$OPENSSL" -DOPENSSL_USE_STATIC_LIBS=TRUE \
  -DCMAKE_INSTALL_PREFIX="$OUT" >/dev/null
cmake --build "$BUILD" --target datachannel-static >/dev/null
rm -rf "$OUT"
mkdir -p "$OUT/lib" "$OUT/include"
cp -R "$SRC/include/rtc" "$OUT/include/"
cp "$BUILD/libdatachannel-static.a" "$OUT/lib/libdatachannel.a"
for lib in libjuice-static.a libsrtp2.a libusrsctp.a; do
  found="$(find "$BUILD" -name "$lib" | head -1)"
  [ -n "$found" ] || { echo "missing $lib" >&2; exit 1; }
  cp "$found" "$OUT/lib/${lib/-static/}"
done
cp "$OPENSSL/lib/libssl.a" "$OPENSSL/lib/libcrypto.a" "$OUT/lib/"
echo "$STAMP" > "$OUT/VERSION"
echo "libdatachannel $STAMP -> $OUT"
