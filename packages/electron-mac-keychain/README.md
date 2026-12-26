# @lobechat/electron-mac-keychain

Stores the device one-time-secret signing identity in a **shared macOS keychain
access group** (`4684H589ZU.com.lobehub.device-secret`), so LobeHub and Lobot on
one machine sign with the same identity instead of one per app.

The entitlement needs a provisioning profile, so electron-builder adds it to the main app only when
one is supplied. Without it `readSeed()` reports `unavailable` and callers keep using per-app
`safeStorage`.
