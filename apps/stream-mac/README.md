# LobeHub Stream (macOS native)

Native Mac side of device streaming: the viewer helper, the per-app proxy template and the
publisher. Design: `document/mac-native-stream` (Artideck).

The existing Electron streaming (`apps/desktop/src/main/modules/streaming`) stays as the legacy path
for Windows and Linux viewers. Both speak the same wire protocol; its source of truth is
`packages/electron-client-ipc/src/streaming/protocol.ts`.

```bash
swift test
```
