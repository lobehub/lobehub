# @lobechat/electron-mac-stream

macOS-only N-API addon behind device streaming. It reads a booted iOS Simulator's framebuffer
directly from CoreSimulator (no Simulator.app window, no Screen Recording permission) and encodes it
with VideoToolbox into AVCC access units for the streaming transport.

CoreSimulator is a private framework; the selectors used here match Xcode 27. When they are missing,
`openSimulatorStream` throws and the Simulator source is reported as unavailable.

Smoke test (boots and deletes a throwaway Simulator):

```bash
node scripts/smoke-sim.mjs --boot-temp --seconds 20
```
