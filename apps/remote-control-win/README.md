# LobeHub Remote Control (Windows native)

The Windows side of remote control: one native program, `lobehub-remote-control.exe`, that runs as a
LocalSystem service and as a SYSTEM publisher in the console session. It connects to the device
gateway, runs WebRTC (libdatachannel) and captures, encodes and injects input itself, so a viewer can
operate windows that run as administrator. Design: `document/win-stream-elevation` (Artideck).

It speaks the same wire protocol as the Mac native publisher (`apps/stream-mac`) and the Electron
streaming; the source of truth is `packages/electron-client-ipc/src/streaming/protocol.ts`. It talks
to LobeHub over the native helper protocol of `apps/desktop/src/main/modules/streaming/native`.

## Build (Windows, Visual Studio 2022 Build Tools)

```powershell
./scripts/build-deps.ps1            # static OpenSSL (vcpkg) and libdatachannel into vendor/
cmake -S . -B build
cmake --build build --config Release
ctest --test-dir build -C Release --output-on-failure
```

`VCPKG_ROOT` picks where vcpkg lives (default `%USERPROFILE%\vcpkg`). On a machine that cannot
download GitHub release assets, fetch them elsewhere and drop them in place first: the Strawberry
Perl, NASM and jom archives OpenSSL's port names into `<vcpkg>\downloads\`, the libdatachannel
checkout with its submodules into `vendor\src\libdatachannel-v0.24.6\`, and
`googletest-1.15.2.zip` into `vendor\`.
