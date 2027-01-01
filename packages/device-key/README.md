# @lobechat/device-key

One identity key per computer, for enhanced account security. LobeHub and Lobot share it: the same
key, the same security code. It is not the identity of one-time secrets (`secret-channel`).

- `.` runs anywhere: the security code, the signed message and signature verification.
- `./node` holds the key. `DeviceKeyStore` needs the addon of `@lobechat/electron-device-key`.

## Format, version 1

- ECDSA over P-256 with SHA-256, the one algorithm the Secure Enclave, TPMs and Android Keystore
  all support. Nothing in the format depends on the platform or on where the key is kept.
- Public key: the uncompressed point (65 bytes), base64url. Signature: r‖s (64 bytes), base64url;
  both values of `s` are valid.
- A signature covers a label, the algorithm, its purpose and the payload, each with its length.
- The security code belongs to a **key**. On a computer that is the whole computer; where apps
  cannot share a key (Android) it would be one app.

## Where the key is kept

| System  | First choice              | If that cannot be used                        |
| ------- | ------------------------- | --------------------------------------------- |
| macOS   | Secure Enclave            | Keychain; a file when the build is not signed |
| Windows | TPM                       | Windows key store (CNG)                       |
| Linux   | System keyring (software) | A file only this user can read                |

Everything but the Secure Enclave and the TPM counts as degraded. Which one works is found out by
making a key and signing with it, not from the system version. It is decided once, when the
computer joins; a key that fails later is reported and never replaced by a weaker one.

`~/.lobehub/device-security/identity.json` records the choice and the public key. The first app to
write it wins. Any program of the same user can change that file, as it could the app itself.
