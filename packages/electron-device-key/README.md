# @lobechat/electron-device-key

The system key stores behind `@lobechat/device-key`.

| System  | Backends                     | API                                                             |
| ------- | ---------------------------- | --------------------------------------------------------------- |
| macOS   | `secure-enclave`, `keychain` | Security framework, data protection keychain                    |
| Windows | `tpm`, `cng`                 | CNG (`NCrypt*`), persisted per user                             |
| Linux   | `keyring`                    | Secret Service through libsecret, loaded at run time if present |

On macOS the keys sit in the access group LobeHub and Lobot already share
(`<APPLE_TEAM_ID>.com.lobehub.device-secret`), which a build only has with a provisioning profile.
They are key items; the one-time secret identity in that group is a password item and is not touched.

`pnpm build:native && pnpm smoke` tries the stores of the machine it runs on. Linux skips the build
on install; packaging runs `build:native`.
