package keys

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

const (
	nonceSize = 12
	tagSize   = 16
)

// Vault encrypts client secrets in the format of KeyVaultsGateKeeper:
// hex(nonce):hex(tag):hex(ciphertext) with AES-GCM.
type Vault struct {
	encrypt cipher.AEAD
	decrypt []cipher.AEAD
}

// NewVault takes KEY_VAULTS_SECRET and an optional earlier secret that values
// may still be encrypted with.
func NewVault(secret, fallback string) (*Vault, error) {
	out := &Vault{}
	for _, value := range []string{secret, strings.TrimSpace(fallback)} {
		if value == "" && len(out.decrypt) > 0 {
			continue
		}
		key, err := base64.StdEncoding.DecodeString(value)
		if err != nil {
			key, err = base64.RawStdEncoding.DecodeString(value)
		}
		if err != nil {
			return nil, errors.New("the secret is not base64")
		}
		block, err := aes.NewCipher(key)
		if err != nil {
			return nil, fmt.Errorf("the secret has %d bytes instead of 16, 24 or 32", len(key))
		}
		aead, err := cipher.NewGCM(block)
		if err != nil {
			return nil, err
		}
		out.decrypt = append(out.decrypt, aead)
	}
	out.encrypt = out.decrypt[0]
	return out, nil
}

func (v *Vault) Encrypt(plain string) string {
	nonce := make([]byte, nonceSize)
	_, _ = rand.Read(nonce) // never fails
	sealed := v.encrypt.Seal(nil, nonce, []byte(plain), nil)
	body, tag := sealed[:len(sealed)-tagSize], sealed[len(sealed)-tagSize:]
	return hex.EncodeToString(nonce) + ":" + hex.EncodeToString(tag) + ":" + hex.EncodeToString(body)
}

func (v *Vault) Decrypt(value string) (string, error) {
	parts := strings.Split(value, ":")
	if len(parts) != 3 {
		return "", errors.New("the value has an unknown format")
	}
	var raw [3][]byte
	for i, part := range parts {
		decoded, err := hex.DecodeString(part)
		if err != nil {
			return "", errors.New("the value has an unknown format")
		}
		raw[i] = decoded
	}
	if len(raw[0]) != nonceSize || len(raw[1]) != tagSize {
		return "", errors.New("the value has an unknown format")
	}
	for _, aead := range v.decrypt {
		if plain, err := aead.Open(nil, raw[0], append(raw[2], raw[1]...), nil); err == nil {
			return string(plain), nil
		}
	}
	return "", errors.New("no secret decrypts the value")
}
