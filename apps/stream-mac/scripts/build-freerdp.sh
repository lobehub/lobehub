#!/bin/bash
# The embedded viewer links statically, using the same OpenSSL as libdatachannel. Windows' sign-in
# (NTLM) needs MD4 and RC4, which OpenSSL 3+ keeps in a legacy module a signed app cannot load, so
# FreeRDP carries its own (WITH_INTERNAL_*).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION=3.35.1
OUT="$ROOT/vendor/freerdp"
SRC="$ROOT/vendor/src/freerdp-$VERSION"
# Our patch: RDP-UDP over a datagram socket the app relays, never one FreeRDP dials itself.
PATCH="$ROOT/scripts/freerdp-datagram-path.patch"
STAMP="$VERSION-$(cat "$0" "$PATCH" | shasum -a 256 | cut -c1-12)"
if [[ -f "$OUT/VERSION" && "$(cat "$OUT/VERSION")" == "$STAMP" ]]; then exit 0; fi
OPENSSL="${OPENSSL_ROOT_DIR:-$(brew --prefix openssl@4)}"
mkdir -p "$ROOT/vendor/src"
cd "$ROOT/vendor/src"
ARCHIVE="freerdp-$VERSION.tar.gz"
if [[ ! -f "$ARCHIVE" ]]; then
  curl --fail --location --retry 3 "https://github.com/FreeRDP/FreeRDP/releases/download/$VERSION/$ARCHIVE" -o "$ARCHIVE.tmp"
  mv "$ARCHIVE.tmp" "$ARCHIVE"
fi
echo "c9d237918f6ddb0823710ecb9e1e4ff3a4ccf6d0125a444dbf4dac7f0f20fbdb  $ARCHIVE" | shasum -a 256 -c -
# Always from the archive, so the patch applies to pristine sources.
rm -rf "$SRC"
tar xzf "$ARCHIVE"
patch -p1 -d "$SRC" --forward --silent < "$PATCH"
cmake -S "$SRC" -B "$SRC/build-static" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=14.2 -DCMAKE_INSTALL_PREFIX="$OUT" -DBUILD_SHARED_LIBS=OFF \
  -DOPENSSL_ROOT_DIR="$OPENSSL" -DOPENSSL_USE_STATIC_LIBS=TRUE \
  -DWITH_CLIENT=OFF -DWITH_SERVER=OFF -DWITH_SAMPLE=OFF -DWITH_X11=OFF -DWITH_MANPAGES=OFF \
  -DWITH_FFMPEG=OFF -DWITH_SWSCALE=OFF -DWITH_KRB5=OFF -DWITH_CUPS=OFF -DWITH_JSON_DISABLED=ON \
  -DWITH_SMARTCARD_PCSC=OFF -DWITH_PKCS11=OFF -DWITH_URIPARSER=OFF -DWITH_MACAUDIO=OFF \
  -DCHANNEL_URBDRC=OFF -DWITH_WEBVIEW=OFF -DWITH_OPUS=OFF -DWITH_AAD=OFF \
  -DWITH_INTERNAL_MD4=ON -DWITH_INTERNAL_RC4=ON -DWITH_INTERNAL_MD5=ON -DWITH_RDPEUDP=ON
cmake --build "$SRC/build-static" --target install
cp "$SRC/LICENSE" "$OUT/LICENSE"
echo "$STAMP" > "$OUT/VERSION"
