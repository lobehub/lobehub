# @lobechat/electron-mac-keychain

Stores the device one-time-secret signing identity in a **shared macOS keychain
access group** (`4684H589ZU.com.lobehub.device-secret`), so LobeHub and Lobot on
one machine sign with the same identity instead of one per app.

Both apps are signed by the same team and declare the group in
`keychain-access-groups`; the system only lets apps it has verified as carrying
that entitlement reach the item. On a build signed by another team the native
binding is unavailable and callers fall back to per-app `safeStorage`.
