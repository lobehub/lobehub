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
- The security code belongs to a **key**. On a computer that is the whole computer; where apps
  cannot share a key (Android) it would be one app.

## Encryption key and master key

A device key only signs. So that others can encrypt to a computer, it also has an encryption key: a
P-256 point and an ML-KEM-768 key, 1249 bytes, signed by the device key (`encryption-key`). Both halves
have to be broken to read what was sealed for it, on every system. `src/seal.ts` has the format.

The account's **master key** is 32 random bytes made on one computer. It encrypts nothing itself: every
kind of credential gets a key of its own from `deriveFromMasterKey`. For each device that has it there is
a share: the master key sealed for the device, signed by the device that made it (`master-key-share`)
together with the account, the master key's ID and the recipient. The server keeps only the shares. The
master key is never written to disk in plain text and is overwritten after use.

Giving it to another device needs a person, who compares that device's security code. The code belongs to
the device key, which vouches for the encryption key, so a server cannot put in a key of its own.

## Recovery

For when no device has the master key any more. Each way to recover keeps one more ciphertext of the master
key. None of them is the master key, and a device that has it makes them, signed (`master-key-recovery`).

Every way has two secrets. `auth` shows the server who asks: it keeps the SHA-256 of it and hands out the
ciphertext only for the real one. `secret` decrypts and never leaves the computer. Neither tells anything
about the other. The ciphertext is symmetric (AES-256-GCM, the key from HKDF with the account, the way and
the master key's ID), so a server cannot make one for a master key of its own.

| Way           | Rating   | Where the two secrets come from                                                 |
| ------------- | -------- | ------------------------------------------------------------------------------- |
| Passkey       | Standard | The PRF extension of WebAuthn, for a fixed input; HKDF makes two secrets of it  |
| Recovery code | Low      | 50 random Base32 characters: the first half is `auth`, the second half `secret` |

- The passkeys are those that sign in to the website. An app asks the system for them (`src/nativePasskey.ts`),
  on macOS 15 or later if it is signed for the domain of the website, and on Windows. What the passkey derives
  then stays in the main process. Windows lets an app ask for the passkeys of any domain, so the app only asks
  for those of the server it is connected to.
- Everywhere else, and for passkeys that only a browser has, the browser does it. The app makes a key pair for one
  request (`src/passkeyRequests.ts`) and opens the website with the hash of the public key. The page has the
  passkey derive its secret and seals that for the app (`src/passkey.ts`). Both show a code made from the
  public key. The page never has the master key, but it does see what the passkey derives: the website has to
  be trusted while that happens.
- Not every place that keeps passkeys supports PRF. It is tried for real before a passkey is added.
- The low rating: whoever has the code and can sign in to the account gets the master key.
- A passkey deleted outside the website, in a password manager for example, stays listed here and recovers
  nothing.

What this does not do yet, and has to before real credentials depend on it:

- No check of the person (Touch ID, Windows Hello) when the master key is used.
- A device trusts a share signed by any key. A malicious server could make up a device and hand out a
  master key it knows, so the page shows who gave it and the code of that device. Signed trust between
  the devices will replace this.
- Removing a device does not change the master key, which that device may have kept. A reset does.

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
write it wins. `encryption-<hash of the device key>.json` next to it is about the encryption key: its P-256
half is kept where the device key is, and so is its ML-KEM half in the Secure Enclave from macOS 26 on.
Elsewhere no chip does ML-KEM, so its seed is in that file, encrypted with the P-256 half. Any program of the same user can change that file, as it could the app itself.
