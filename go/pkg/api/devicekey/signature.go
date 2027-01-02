package devicekey

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/mldsa"
	"crypto/mlkem"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"math/big"
)

const (
	// es256 is ECDSA over P-256 with SHA-256, which the chips of computers and
	// phones have.
	es256 = "ES256"
	// mldsa65 is the one that quantum computers do not break. Newer Macs have it.
	mldsa65        = "ML-DSA-65"
	signatureLabel = "lobehub/device-key/signature/v1"
	// registering is what the signature is for. One that was made for something
	// else does not register a key.
	registering = "register"
	// encrypting vouches for the key that others encrypt to for a device.
	encrypting = "encryption-key"
	// sharing vouches for a share of the master key.
	sharing = "master-key-share"
	// recovering vouches for the master key as it is kept for a way to recover it.
	recovering = "master-key-recovery"

	// A point on P-256, then an ML-KEM-768 key.
	pointSize         = 65
	encryptionKeySize = pointSize + mlkem.EncapsulationKeySize768
	// What seal in packages/device-key/src/seal.ts makes of a master key: a point, a
	// ciphertext of ML-KEM-768, and 32 bytes with a tag of 16.
	sealedSize = pointSize + mlkem.CiphertextSize768 + 32 + 16
	// What sealWithSecret there makes of it: a salt of 32 bytes, and the same.
	sealedWithSecretSize = 32 + 32 + 16
)

// encoding refuses a second way to write the same bytes, so that a key is stored
// only once.
var encoding = base64.RawURLEncoding.Strict()

// publicKey checks signatures, over the digest that its algorithm is part of.
type publicKey interface {
	signed(context string, payload, signature []byte) bool
}

type (
	p256Key  struct{ *ecdsa.PublicKey }
	mlDSAKey struct{ *mldsa.PublicKey }
)

// parsePublicKey takes an ML-DSA-65 key, or an uncompressed point that is on the
// curve. Their lengths differ.
func parsePublicKey(encoded string) (publicKey, error) {
	raw, err := encoding.DecodeString(encoded)
	if err != nil {
		return nil, err
	}
	if len(raw) == mldsa.MLDSA65PublicKeySize {
		key, err := mldsa.NewPublicKey(mldsa.MLDSA65(), raw)
		if err != nil {
			return nil, err
		}
		return mlDSAKey{key}, nil
	}
	key, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw)
	if err != nil {
		return nil, err
	}
	return p256Key{key}, nil
}

// digest is signatureDigest in packages/device-key/src/protocol.ts.
func digest(algorithm, context string, payload []byte) []byte {
	hash := sha256.Sum256(frame([]byte(signatureLabel), []byte(algorithm), []byte(context), payload))
	return hash[:]
}

// frame puts its length in front of each part, so that two different lists never
// give the same bytes.
func frame(parts ...[]byte) []byte {
	var out []byte
	for _, part := range parts {
		out = binary.BigEndian.AppendUint32(out, uint32(len(part)))
		out = append(out, part...)
	}
	return out
}

// encryptionKeyOf tells whether it is an encryption key that the device vouches for.
func encryptionKeyOf(device publicKey, encryptionKey, signature string) bool {
	raw, ok := parseEncryptionKey(encryptionKey)
	return ok && signed(device, encrypting, raw, signature)
}

// parseEncryptionKey tells whether it has the form of an encryption key.
func parseEncryptionKey(encoded string) ([]byte, bool) {
	raw, err := encoding.DecodeString(encoded)
	if err != nil || len(raw) != encryptionKeySize {
		return nil, false
	}
	if _, err := ecdh.P256().NewPublicKey(raw[:pointSize]); err != nil {
		return nil, false
	}
	_, err = mlkem.NewEncapsulationKey768(raw[pointSize:])
	return raw, err == nil
}

// signed tells whether the key made the signature.
func signed(key publicKey, context string, payload []byte, signature string) bool {
	raw, err := encoding.DecodeString(signature)
	return err == nil && key.signed(context, payload, raw)
}

// The signature is r and s of 32 bytes each. Chips return either of the two valid
// values of s.
func (key p256Key) signed(context string, payload, signature []byte) bool {
	return len(signature) == 64 && ecdsa.Verify(key.PublicKey, digest(es256, context, payload),
		new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:]))
}

func (key mlDSAKey) signed(context string, payload, signature []byte) bool {
	return mldsa.Verify(key.PublicKey, digest(mldsa65, context, payload), signature, nil) == nil
}
