package modelclient

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// vault is KeyVaultsGateKeeper.
type vault struct {
	// keys are the active key and, during a rotation, the one before it.
	keys []cipher.AEAD
}

// Node reads base64 with either alphabet and without padding.
var plainBase64 = strings.NewReplacer("-", "+", "_", "/", "=", "")

func newVault(active, fallback string) (*vault, error) {
	if strings.TrimSpace(active) == "" {
		return nil, errors.New("KEY_VAULTS_SECRET is not set")
	}
	v := &vault{}
	for _, secret := range []struct{ name, value string }{{"KEY_VAULTS_SECRET", active}, {"KEY_VAULTS_FALLBACK_SECRET", fallback}} {
		if strings.TrimSpace(secret.value) == "" || len(v.keys) > 0 && secret.value == active {
			continue
		}
		raw, err := base64.RawStdEncoding.DecodeString(plainBase64.Replace(strings.TrimSpace(secret.value)))
		if err != nil {
			return nil, fmt.Errorf("%s is not base64", secret.name)
		}
		block, err := aes.NewCipher(raw)
		if err != nil {
			return nil, fmt.Errorf("%s must hold 16, 24 or 32 bytes", secret.name)
		}
		key, err := cipher.NewGCM(block)
		if err != nil {
			return nil, err
		}
		v.keys = append(v.keys, key)
	}
	return v, nil
}

var errSealed = errors.New("the credential cannot be decrypted with the configured key")

// open reads hex(iv):hex(tag):hex(ciphertext).
func (v *vault) open(sealed string) (*js.Object, error) {
	parts := strings.Split(sealed, ":")
	if len(parts) != 3 {
		return nil, errSealed
	}
	var raw [3][]byte
	for i, part := range parts {
		var err error
		if raw[i], err = hex.DecodeString(part); err != nil {
			return nil, errSealed
		}
	}
	iv, tag, text := raw[0], raw[1], raw[2]
	for _, key := range v.keys {
		if len(iv) != key.NonceSize() || len(tag) != key.Overhead() {
			return nil, errSealed
		}
		plain, err := key.Open(nil, iv, append(text[:len(text):len(text)], tag...), nil)
		if err != nil {
			continue
		}
		value, err := js.Parse(string(plain))
		if fields := js.AsObject(value); err == nil && fields != nil {
			return fields, nil
		}
		return nil, errSealed
	}
	return nil, errSealed
}

func (v *vault) seal(fields *js.Object) string {
	key := v.keys[0]
	iv := make([]byte, key.NonceSize())
	_, _ = rand.Read(iv)
	sealed := key.Seal(nil, iv, js.Stringify(fields), nil)
	split := len(sealed) - key.Overhead()
	return hex.EncodeToString(iv) + ":" + hex.EncodeToString(sealed[split:]) + ":" + hex.EncodeToString(sealed[:split])
}
