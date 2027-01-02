package devicekey

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/mldsa"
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

// digest is signatureDigest in packages/device-key/src/protocol.ts. Each part has
// its length in front, so two different lists never give the same bytes.
func digest(algorithm, context string, payload []byte) []byte {
	hash := sha256.New()
	for _, part := range [][]byte{[]byte(signatureLabel), []byte(algorithm), []byte(context), payload} {
		var length [4]byte
		binary.BigEndian.PutUint32(length[:], uint32(len(part)))
		hash.Write(length[:])
		hash.Write(part)
	}
	return hash.Sum(nil)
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
