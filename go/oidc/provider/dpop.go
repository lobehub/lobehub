package provider

import (
	"crypto"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math"
	"net/url"
	"time"

	"github.com/go-jose/go-jose/v4"
)

// proofWindow is how far the clock of a client may be off.
const proofWindow = 60

var proofAlgorithms = []jose.SignatureAlgorithm{jose.ES256, jose.EdDSA}

// proof checks the DPoP header (RFC 9449) and returns the thumbprint of the
// key, or "" without one. accessToken is the token that the request presents.
func (r *request) proof(accessToken string) (string, error) {
	header := r.r.Header.Get("DPoP")
	if header == "" {
		return "", nil
	}
	bad := func(description string) error { return protocolError("invalid_dpop_proof", description) }

	parsed, err := jose.ParseSignedCompact(header, proofAlgorithms)
	if err != nil {
		return "", bad("invalid DPoP key binding")
	}
	protected := parsed.Signatures[0].Protected
	key := protected.JSONWebKey
	if typ, _ := protected.ExtraHeaders[jose.HeaderType].(string); typ != "dpop+jwt" || key == nil || !key.Valid() || !key.IsPublic() {
		return "", bad("invalid DPoP key binding")
	}
	payload, err := parsed.Verify(key)
	if err != nil {
		return "", bad("invalid DPoP key binding")
	}
	var claims struct {
		IssuedAt float64 `json:"iat"`
		ID       string  `json:"jti"`
		Method   string  `json:"htm"`
		URL      string  `json:"htu"`
		Nonce    any     `json:"nonce"`
		Token    string  `json:"ath"`
	}
	if err := json.Unmarshal(payload, &claims); err != nil {
		return "", bad("invalid DPoP key binding")
	}
	switch {
	case claims.IssuedAt == 0:
		return "", bad("DPoP proof must have a iat number property")
	case claims.ID == "":
		return "", bad("DPoP proof must have a jti string property")
	case claims.Nonce != nil && claims.Nonce != "":
		return "", bad("DPoP nonces are not supported")
	case math.Abs(float64(time.Now().Unix())-claims.IssuedAt) > proofWindow:
		return "", bad("DPoP proof iat is not recent enough")
	case claims.Method != r.r.Method:
		return "", bad("DPoP proof htm mismatch")
	}
	target, err := url.Parse(claims.URL)
	if err != nil {
		return "", bad("DPoP proof htu mismatch")
	}
	target.RawQuery, target.Fragment = "", ""
	if target.String() != r.base+r.path() {
		return "", bad("DPoP proof htu mismatch")
	}
	if accessToken != "" && claims.Token != hash(accessToken) {
		return "", bad("DPoP proof ath mismatch")
	}
	sum, err := key.Thumbprint(crypto.SHA256)
	if err != nil {
		return "", bad("invalid DPoP key binding")
	}
	return base64.RawURLEncoding.EncodeToString(sum), nil
}

// hash is the SHA-256 of a value, as PKCE and DPoP write it.
func hash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
