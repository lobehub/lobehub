# @lobechat/electron-device-key

The system key stores behind `@lobechat/device-key`.

| System   | Backends                                         | API                                                             |
| -------- | ------------------------------------------------ | --------------------------------------------------------------- |
| macOS    | `secure-enclave`, `keychain`                     | Security framework, data protection keychain                    |
| macOS 26 | `secure-enclave-ml-dsa`, `secure-enclave-ml-kem` | CryptoKit, through a small Swift file                           |
| Windows  | `tpm`, `cng`                                     | CNG (`NCrypt*`), persisted per user                             |
| Linux    | `keyring`                                        | Secret Service through libsecret, loaded at run time if present |

On macOS the keys sit in the access group LobeHub and Lobot already share
(`<APPLE_TEAM_ID>.com.lobehub.device-secret`), which a build only has with a provisioning profile.
P-256 keys are key items. CryptoKit's ML-DSA and ML-KEM keys are not keychain keys: a password item of the service
`com.lobehub.device-key` has a block that only the same Secure Enclave can read. The one-time secret
identity in that group is a password item of another service and is not touched.

Building on macOS needs Swift, which the Xcode command line tools have. With an SDK older than macOS
26 the addon builds without ML-DSA and ML-KEM.

A key either signs or agrees on secrets, never both. `agree` returns the SHA-256 digest of the P-256
secret, because the TPM does not hand out the secret itself, or the shared secret of ML-KEM.

It also asks the system for a passkey and has it derive a secret (`deriveFromPasskey`), which Electron does not
offer: AuthenticationServices on macOS 15 or later, for domains in the app's Associated Domains, and
`webauthn.dll` on Windows. Linux has nothing for it.

`pnpm build:native && pnpm smoke` tries the stores of the machine it runs on. Linux skips the build
on install; packaging runs `build:native`.
