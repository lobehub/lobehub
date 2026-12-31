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

## Guests

A colleague the PC's owner gave a grant joins as a guest, as on a Mac (`apps/stream-mac`): let in by
the grant instead of the question at the PC, shown the desktop's picture and nothing beside it (no
sound, files, Remote Desktop, or anything copied on the PC), able to use the pointer and keyboard only
when the grant says control, and ended when the grant is. Disconnect on the pill also refuses the rest
of that grant, kept in `refused-grants.json` beside the configuration so a restart does not forget it.

## Remote Desktop over the stream

Once the person at the PC allowed the desktop, a viewer may show it through Windows Remote Desktop
instead of the H.264 stream. The RDP bytes travel inside the same WebRTC connection on a DataChannel
labelled `rdp-v1` (`src/stream/RdpTunnel.*`, the wire protocol of the Electron publisher's
`transport/rdpTunnel.ts`), which the publisher opens only where Remote Desktop is turned on
(`fDenyTSConnections` is 0) and the link is direct, the LAN, or a relay without bitrate or file
limits. It always dials 127.0.0.1:3389. Capture stops while RDP is shown.

An RDP sign-in moves the user's session off the console. The service keeps the publisher in that
session while a tunnel carries RDP (the publisher sets the `--rdp-event` it was given), and once the
last tunnel ends (`--handback-event`) and Remote Desktop has left the session disconnected, it puts
the session back at the console so the stream can capture it again (`src/service/Placement.*`).
A publisher started by an older service gets neither event and never offers RDP.

While RDP is up the viewer's control messages wait, except `rdp-drop`: files it copied into its
**LobeHub** drive are dropped where it let go. The publisher picks the active Remote Desktop session
(the one connected from loopback, else the only one; `src/media/WindowsRdpDrop.cc`), takes the
token of whoever is signed in there and starts its own `--drop x y` in that session with the
`\\tsclient\LobeHub\<name>` paths, as it does at the console for the stream's drops. It answers
`rdp-dropped` with the same id.
