package devicekey

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"math/big"
)

const (
	// algorithm is ECDSA over P-256 with SHA-256, which the chips of computers and
	// phones have.
	algorithm      = "ES256"
	signatureLabel = "lobehub/device-key/signature/v1"
	// registering is what the signature is for. One that was made for something
	// else does not register a key.
	registering = "register"
)

// encoding refuses a second way to write the same bytes, so that a key is stored
// only once.
var encoding = base64.RawURLEncoding.Strict()

// parsePublicKey takes an uncompressed point and checks that it is on the curve.
func parsePublicKey(encoded string) (*ecdsa.PublicKey, error) {
	point, err := encoding.DecodeString(encoded)
	if err != nil {
		return nil, err
	}
	return ecdsa.ParseUncompressedPublicKey(elliptic.P256(), point)
}

// digest is signatureDigest in packages/device-key/src/protocol.ts. Each part has
// its length in front, so two different lists never give the same bytes.
func digest(context string, payload []byte) []byte {
	hash := sha256.New()
	for _, part := range [][]byte{[]byte(signatureLabel), []byte(algorithm), []byte(context), payload} {
		var length [4]byte
		binary.BigEndian.PutUint32(length[:], uint32(len(part)))
		hash.Write(length[:])
		hash.Write(part)
	}
	return hash.Sum(nil)
}

// signed tells whether the key made the signature, r and s of 32 bytes each. Chips
// return either of the two valid values of s.
func signed(key *ecdsa.PublicKey, context string, payload []byte, signature string) bool {
	raw, err := encoding.DecodeString(signature)
	if err != nil || len(raw) != 64 {
		return false
	}
	return ecdsa.Verify(key, digest(context, payload), new(big.Int).SetBytes(raw[:32]), new(big.Int).SetBytes(raw[32:]))
}
