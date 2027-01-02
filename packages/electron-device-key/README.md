# @lobechat/electron-device-key

The system key stores behind `@lobechat/device-key`.

| System   | Backends                     | API                                                             |
| -------- | ---------------------------- | --------------------------------------------------------------- |
| macOS    | `secure-enclave`, `keychain` | Security framework, data protection keychain                    |
| macOS 26 | `secure-enclave-ml-dsa`      | CryptoKit, through a small Swift file                           |
| Windows  | `tpm`, `cng`                 | CNG (`NCrypt*`), persisted per user                             |
| Linux    | `keyring`                    | Secret Service through libsecret, loaded at run time if present |

On macOS the keys sit in the access group LobeHub and Lobot already share
(`<APPLE_TEAM_ID>.com.lobehub.device-secret`), which a build only has with a provisioning profile.
P-256 keys are key items. CryptoKit's ML-DSA keys are not keychain keys: a password item of the service
`com.lobehub.device-key` has a block that only the same Secure Enclave can read. The one-time secret
identity in that group is a password item of another service and is not touched.

Building on macOS needs Swift, which the Xcode command line tools have. With an SDK older than macOS
26 the addon builds without ML-DSA.

`pnpm build:native && pnpm smoke` tries the stores of the machine it runs on. Linux skips the build
on install; packaging runs `build:native`.
