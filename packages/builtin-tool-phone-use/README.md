# Phone Use builtin tool (Phase 1A: macOS iPhone Mirroring)

Provides `lobe-phone-use` for zero-Xcode, zero-cable iPhone automation on macOS through Apple's native **iPhone Mirroring** window (`com.apple.ScreenContinuity`), powered by LobeHub Desktop's private AUV daemon.

## Architecture

- Public identifier: `lobe-phone-use` (designed to keep a stable tool contract as Phase 2 adds WDA and Android backends).
- Device engine: `@lobechat/device-control/iphone-mirror` (shared by Desktop IPC, Device Gateway, and standalone local MCP/CLI runners).
- Safety boundary: every AUV command is scoped to `com.apple.ScreenContinuity`, and authentication / payment / passcode prompts hand off explicitly to the user via `requestUserTakeover`.
