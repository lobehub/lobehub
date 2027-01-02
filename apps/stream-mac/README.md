# LobeHub Stream (macOS native)

Native Mac side of device streaming: the viewer helper, the per-app proxy template and the
publisher. Design: `document/mac-native-stream` (Artideck).

The existing Electron streaming (`apps/desktop/src/main/modules/streaming`) stays as the legacy path
for Windows and Linux viewers. Both speak the same wire protocol; its source of truth is
`packages/electron-client-ipc/src/streaming/protocol.ts`.

```bash
swift test
```

## Embedded Windows Remote Desktop

Build the native dependencies with CMake, Ninja and static OpenSSL installed. The packaging
script runs both steps automatically. For local development run

```bash
brew install openssl@4 cmake ninja
bash scripts/build-libdatachannel.sh
bash scripts/build-freerdp.sh
swift build --product LobeHubRemote
swift test --filter 'StreamViewerAppTests|StreamLinkTests|StreamViewerTests|StreamProtocolTests'
```

Desktop capture remains the default. Open Remote View for a Windows PC with native capture
support. Once desktop access is granted, choose **High Performance (RDP)** in the Mac source
picker. Use a direct connection or a relay without video or per-file limits. The
Windows Remote Desktop service must already accept NLA connections on loopback port 3389.
The app does not enable the service or change firewall settings.

**Signing in locks the Windows console and can interrupt someone using it.** Keep Desktop
selected for co-viewing. To switch, enter a Windows username (optionally `DOMAIN\user`) and
account password, then compare the SHA-256 certificate fingerprint with one obtained from the
host. Trust applies to this connection only. Selecting Desktop again closes RDP and requests
capture again. The local console still requires unlocking on Windows.

The session follows the window: once Windows' Display Control channel (MS-RDPEDISP) is up,
resizing, Fit and full screen send a new size 300 ms after the window settles. Before that, or
where Windows has none, the session keeps the screen-sized resolution it started with. The
toolbar's scale menu picks **Sharp** (every pixel of a Retina screen, Windows scaled to 200%)
or **Fast** (one pixel per point, 100%), kept per PC.

Every session redirects `~/Library/Application Support/LobeHub Remote/Transfer/<device>` as
the drive **LobeHub**. Files dropped on the picture are copied there (never moved; a taken name
becomes "Name 2"), then the viewer sends `rdp-drop` with their names and where they were let go
(pixels of the session's screen, mapped as the pointer's input is). The publisher drops
`\\tsclient\LobeHub\<name>` there, in the Remote Desktop session, and answers `rdp-dropped`;
without an answer in 12 s (an older publisher) the viewer says they are under This PC › LobeHub.

Both sharing options default to off. With clipboard sync on, copied text and files cross while
the viewer is in front: a Finder copy pastes in Explorer (FreeRDP serves each file when Windows
reads it), and an Explorer copy of up to 2 GB pastes in the Finder (placeholders fetched only
when pasted). A dedicated Mac folder can be shared too, as the **Transfer** drive. Windows has
read, write and delete access to these folders for the duration of the session. Host policies
may disable redirection.

FreeRDP runs inside the viewer. A private socket pair carries its connection through the
helper to the existing WebRTC peer. The ordered `rdp-v1` channel identifies each connection
attempt and limits unacknowledged data to 32 chunks of 16 KiB in each direction. Only the
initiating viewer can use that tunnel. Windows suspends capture once the local service accepts
the TCP connection and resumes capture on failure or disconnect.
