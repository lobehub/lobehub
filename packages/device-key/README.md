# @lobechat/device-key

One identity key per computer, for advanced security. LobeHub and Lobot share it: the same
key, the same security code. It is not the identity of one-time secrets (`secret-channel`).

- `.` runs anywhere: the security code, the signed message and signature verification.
- `./node` holds the key. `DeviceKeyStore` needs the addon of `@lobechat/electron-device-key`.

## Format, version 1

| Algorithm   | Used                                                      | Public key                   | Signature                                   |
| ----------- | --------------------------------------------------------- | ---------------------------- | ------------------------------------------- |
| `ES256`     | Wherever there is no other: all chips support it          | Uncompressed point, 65 bytes | r‖s, 64 bytes; both values of `s` are valid |
| `ML-DSA-65` | In the Secure Enclave from macOS 26 on; quantum-resistant | FIPS 204, 1952 bytes         | FIPS 204 without a context, 3309 bytes      |

- Keys and signatures travel as base64url. The length of a public key tells its algorithm. Nothing in
  the format depends on the platform or on where the key is kept.
- A signature covers the SHA-256 digest of a label, the algorithm, its purpose and the payload, each
  with its length.
- These keys only sign. Encryption would need another kind of key, such as ML-KEM.
- The security code belongs to a **key**. On a computer that is the whole computer; where apps
  cannot share a key (Android) it would be one app.

## Where the key is kept

| System  | First choice              | If that cannot be used                        |
| ------- | ------------------------- | --------------------------------------------- |
| macOS   | Secure Enclave            | Keychain; a file when the build is not signed |
| Windows | TPM                       | Windows key store (CNG)                       |
| Linux   | System keyring (software) | A file only this user can read                |

The apps show this as the security level: high for the Secure Enclave and the TPM, standard for the
keychain, the Windows key store and the keyring, and not secure for a file, which holds the key as
plain text. Everything below high has a reason with it. Which store works is found out by making a
key and signing with it, not from the system version; a Mac whose Secure Enclave has no ML-DSA gets a
P-256 key there, which is no lower level. It is decided once, when the computer joins; a
key that fails later is reported and never replaced by a weaker one.

`~/.lobehub/device-security/identity.json` records the choice and the public key. The first app to
write it wins. Any program of the same user can change that file, as it could the app itself.
