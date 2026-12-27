# @lobechat/electron-mac-keychain

Stores the device one-time-secret signing identity in a **shared macOS keychain
access group** (`<APPLE_TEAM_ID>.com.lobehub.device-secret`), so LobeHub and Lobot on
one machine sign with the same identity instead of one per app.

electron-builder builds the group from `APPLE_TEAM_ID` and, because the entitlement needs a
provisioning profile, adds it to the main app only when one is supplied. At run time the addon reads
the group from the app's own signature. Without it `readSeed()` reports `unavailable` and callers keep using per-app
`safeStorage`.
