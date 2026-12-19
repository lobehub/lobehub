# @lobechat/electron-mac-stream

macOS-only N-API addon behind device streaming. It reads a booted iOS Simulator's framebuffer
directly from CoreSimulator (no Simulator.app window, no Screen Recording permission) and encodes it
with VideoToolbox into AVCC access units for the streaming transport. It also injects touch, keyboard
and hardware-button input into the Simulator through the guest's `dtuhidd` service, again without a
window or a permission prompt.

CoreSimulator is a private framework; the selectors used here match Xcode 27. When they are missing,
`openSimulatorStream` throws and the Simulator source is reported as unavailable.

The Mac's main display is captured with ScreenCaptureKit (`openDisplayStream`, cursor included,
idle frames skipped, encoded with normal rate control capped by DataRateLimits) and driven with
CGEvent mouse and keyboard input (`openDisplayInput`, macOS virtual key codes). These need the
Screen Recording and Accessibility permissions, which `displayPermissions()` reports without
prompting. `requestDisplayPermissions()` asks for the missing ones: the first request prompts, and
every request lists the app under Privacy & Security, where the user turns it on.

Sound is encoded to Opus (48 kHz stereo, 20 ms, 64 kbps) with AudioToolbox. The display stream
captures it with ScreenCaptureKit when given `onAudio` (no extra permission). A Simulator's sound
comes from `openProcessAudio`, a Core Audio process tap over its `launchd_sim` tree (macOS 14.2+,
asks once for "System Audio Recording Only").

Smoke tests (the Simulator ones boot and delete a throwaway Simulator):

```bash
node scripts/smoke-sim.mjs --boot-temp --seconds 20
node scripts/smoke-hid.mjs --boot-temp
# --input circles the cursor 30 points for 3 s and puts it back; no clicks or keys
node scripts/smoke-display.mjs [--input]
# plays the file out loud; use real music, never a test tone
node scripts/smoke-audio.mjs --source simulator --boot-temp --music <file>
node scripts/smoke-audio.mjs --source display --music <file>
```
