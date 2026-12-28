# @lobechat/electron-win-stream

Windows-only N-API addon behind device streaming, the counterpart of `@lobechat/electron-mac-stream`.
It loads only on win32; on every other platform `isSupported()` is false and its functions do
nothing.

`raiseTimerResolution()` calls `timeBeginPeriod(1)` for the stream host process. libdatachannel's
`PacingHandler` gives each run at most one send interval (2 ms) of budget, and Windows' default
15.6 ms timer runs it about every 15.6 ms, so without it a Windows publisher sends at about an eighth
of its pacing rate and falls seconds behind once the picture moves.

Built with node-gyp and MSVC (`pnpm --filter @lobechat/electron-win-stream build:native`); the
desktop build discovers it through `lobechat.nativeAddonPlatforms`.
