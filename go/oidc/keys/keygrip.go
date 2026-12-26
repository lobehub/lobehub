package keys

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
)

// Keygrip signs cookies like the npm package of that name, so that a browser
// keeps its session when the implementation changes. The first key signs, and
// every key verifies.
type Keygrip []string

func sign(key, value string) string {
	mac := hmac.New(sha1.New, []byte(key))
	mac.Write([]byte(value))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// Sign returns the value of the ".sig" cookie.
func (k Keygrip) Sign(name, value string) string {
	return sign(k[0], name+"="+value)
}

// Index returns which key made the signature, or -1.
func (k Keygrip) Index(name, value, signature string) int {
	found := -1
	for i, key := range k {
		if hmac.Equal([]byte(sign(key, name+"="+value)), []byte(signature)) && found < 0 {
			found = i
		}
	}
	return found
}

func (k Keygrip) Verify(name, value, signature string) bool {
	return k.Index(name, value, signature) >= 0
}
