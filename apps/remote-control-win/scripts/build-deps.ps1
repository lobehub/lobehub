# Builds the native dependencies into vendor/: static OpenSSL and libopus (the sound's encoder) through
# vcpkg, and libdatachannel at the version node-datachannel and apps/stream-mac pin (v0.24.6), with
# libjuice, libsrtp2 and usrsctp, all with the static MSVC runtime (/MT) so the program carries them
# and needs no redistributable. Idempotent: skips what is already built at the pinned version.
$ErrorActionPreference = 'Stop'
$Version = 'v0.24.6'
$Stamp = "$Version-static-mt-juice401"
$Root = Split-Path -Parent $PSScriptRoot
$Vendor = Join-Path $Root 'vendor'
$Out = Join-Path $Vendor 'libdatachannel'
$Src = Join-Path $Vendor "src\libdatachannel-$Version"
$Vcpkg = if ($env:VCPKG_ROOT) { $env:VCPKG_ROOT } else { Join-Path $env:USERPROFILE 'vcpkg' }
$Triplet = 'x64-windows-static'
$OpenSsl = Join-Path $Vcpkg "installed\$Triplet"

function Use-Vcpkg {
  if (Test-Path "$Vcpkg\vcpkg.exe") { return }
  if (-not (Test-Path "$Vcpkg\bootstrap-vcpkg.bat")) {
    if (Test-Path $Vcpkg) { Remove-Item -Recurse -Force $Vcpkg }
    git clone --quiet --depth 1 https://github.com/microsoft/vcpkg.git $Vcpkg
    if ($LASTEXITCODE -ne 0) { throw 'could not clone vcpkg' }
  }
  & "$Vcpkg\bootstrap-vcpkg.bat" -disableMetrics | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'could not bootstrap vcpkg' }
}

# libopus: the desktop's sound as Opus, as the Mac publisher sends it.
$Opus = Join-Path $Vendor 'opus'
if (-not (Test-Path "$Opus\lib\opus.lib")) {
  if (-not (Test-Path "$OpenSsl\lib\opus.lib")) {
    Use-Vcpkg
    & "$Vcpkg\vcpkg.exe" install "opus:$Triplet" --disable-metrics
    if ($LASTEXITCODE -ne 0) { throw 'vcpkg could not build libopus' }
  }
  New-Item -ItemType Directory -Force "$Opus\lib", "$Opus\include" | Out-Null
  Copy-Item "$OpenSsl\lib\opus.lib" "$Opus\lib\"
  Copy-Item -Recurse -Force "$OpenSsl\include\opus" "$Opus\include\"
  Write-Host "libopus -> $Opus"
}

if ((Test-Path "$Out\VERSION") -and ((Get-Content "$Out\VERSION") -eq $Stamp)) {
  # Headers added after the first build of this pin: the HMAC and Ed25519 code includes them.
  if (-not (Test-Path "$Out\include\openssl\evp.h")) { Copy-Item -Recurse "$OpenSsl\include\openssl" "$Out\include\" }
  Write-Host "libdatachannel $Stamp already built"
  exit 0
}

if (-not (Test-Path "$OpenSsl\lib\libssl.lib")) {
  Use-Vcpkg
  & "$Vcpkg\vcpkg.exe" install "openssl:$Triplet" --disable-metrics
  if ($LASTEXITCODE -ne 0) { throw 'vcpkg could not build OpenSSL' }
}

if (-not (Test-Path $Src)) {
  # Sources as upstream has them (LF), submodules too: the libjuice patch below applies to those.
  git -c core.autocrlf=false clone --quiet --depth 1 --branch $Version --recurse-submodules --shallow-submodules https://github.com/paullouisageneau/libdatachannel.git $Src
  if ($LASTEXITCODE -ne 0) { throw 'could not clone libdatachannel' }
}

# Upstream libjuice 3cfafa916 (in libjuice v1.7.6, libdatachannel v0.24.9), kept with the Mac build's
# patches: without it a TURN server that answers a retransmitted first Allocate twice makes libjuice
# give up the relay, and a PC that can only meet its viewer through TURN never connects.
$JuicePatch = Join-Path $Root '..\stream-mac\scripts\libjuice-duplicate-401.patch'
$Juice = Join-Path $Src 'deps\libjuice'
# Already applied when it reverses cleanly. Its "does not apply" on stderr is the answer, not an error.
$ErrorActionPreference = 'Continue'
git -C $Juice apply --check --reverse $JuicePatch 2>$null
$JuiceApplied = $LASTEXITCODE -eq 0
$ErrorActionPreference = 'Stop'
if (-not $JuiceApplied) {
  git -C $Juice apply $JuicePatch
  if ($LASTEXITCODE -ne 0) { throw 'could not patch libjuice' }
}

$Build = Join-Path $Src 'build-static'
cmake -S $Src -B $Build -A x64 -DNO_EXAMPLES=ON -DNO_TESTS=ON -DNO_WEBSOCKET=ON `
  -DOPENSSL_ROOT_DIR="$OpenSsl" -DOPENSSL_USE_STATIC_LIBS=TRUE -DOPENSSL_MSVC_STATIC_RT=TRUE `
  -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'libdatachannel configure failed' }
cmake --build $Build --config Release --target datachannel-static
if ($LASTEXITCODE -ne 0) { throw 'libdatachannel build failed' }

if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
New-Item -ItemType Directory -Force "$Out\lib", "$Out\include" | Out-Null
Copy-Item -Recurse "$Src\include\rtc" "$Out\include\"
Copy-Item (Join-Path $Build 'Release\datachannel-static.lib') "$Out\lib\datachannel.lib"
foreach ($pair in @(@('juice-static.lib', 'juice.lib'), @('srtp2.lib', 'srtp2.lib'), @('usrsctp.lib', 'usrsctp.lib'))) {
  $found = Get-ChildItem -Recurse $Build -Filter $pair[0] | Where-Object { $_.FullName -match '\\Release\\' } | Select-Object -First 1
  if (-not $found) { throw "missing $($pair[0])" }
  Copy-Item $found.FullName "$Out\lib\$($pair[1])"
}
Copy-Item "$OpenSsl\lib\libssl.lib", "$OpenSsl\lib\libcrypto.lib" "$Out\lib\"
Copy-Item -Recurse "$OpenSsl\include\openssl" "$Out\include\"
Set-Content "$Out\VERSION" $Stamp
Write-Host "libdatachannel $Stamp -> $Out"
