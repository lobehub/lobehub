# mac-media

The macOS media code LobeHub's streaming shares: capture (ScreenCaptureKit, windows, cursor, process
audio taps), encode (VideoToolbox, Opus), input (CGEvent, key capture), Simulator, clipboard and lock
screen. Objective-C++, one folder per capability.

- `packages/electron-mac-stream` compiles these files into its Node addon (`binding.gyp`); its
  `native/addon.mm` is only the N-API glue.
- `apps/stream-mac` (the native Mac app) uses the Swift package in this folder.
- `tools/DropHelper.mm` is the `lobehub-drop` helper executable.

`swift build` here checks that the library builds on its own.
