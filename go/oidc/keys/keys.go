// Package keys signs tokens and publishes the public keys.
package keys

import (
	"crypto"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/go-jose/go-jose/v4"
)

// Algorithm signs every token.
const Algorithm = jose.RS256

// Set is a JSON Web Key Set with private keys. The first key signs, and every
// key verifies, so a new key goes first and the old one stays until its tokens
// have expired.
type Set struct {
	keys []jose.JSONWebKey
}

// Parse reads the value of JWKS_KEY.
func Parse(value string) (*Set, error) {
	var raw jose.JSONWebKeySet
	if err := json.Unmarshal([]byte(value), &raw); err != nil {
		// The error can repeat a part of the key.
		return nil, errors.New("the value is not a JSON Web Key Set")
	}
	out := &Set{}
	for i, key := range raw.Keys {
		if key.Algorithm != "" && key.Algorithm != string(Algorithm) || key.Use != "" && key.Use != "sig" {
			continue
		}
		// "alg" is optional, so the kind of key decides too.
		switch key.Key.(type) {
		case *rsa.PrivateKey, *rsa.PublicKey:
		default:
			continue
		}
		if key.IsPublic() || !key.Valid() {
			return nil, fmt.Errorf("key %d has no usable private part", i+1)
		}
		if key.KeyID == "" {
			sum, err := key.Thumbprint(crypto.SHA256)
			if err != nil {
				return nil, fmt.Errorf("key %d: %w", i+1, err)
			}
			key.KeyID = base64.RawURLEncoding.EncodeToString(sum)
		}
		key.Algorithm, key.Use = string(Algorithm), "sig"
		out.keys = append(out.keys, key)
	}
	if len(out.keys) == 0 {
		return nil, fmt.Errorf("there is no %s key for signatures", Algorithm)
	}
	return out, nil
}

// Sign returns a signed token. The type goes into the header when it is set.
func (s *Set) Sign(typ string, claims any) (string, error) {
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	options := &jose.SignerOptions{}
	if typ != "" {
		options.WithType(jose.ContentType(typ))
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: Algorithm, Key: s.keys[0]}, options)
	if err != nil {
		return "", err
	}
	signed, err := signer.Sign(payload)
	if err != nil {
		return "", err
	}
	return signed.CompactSerialize()
}

// Public returns the keys that others verify with.
func (s *Set) Public() jose.JSONWebKeySet {
	var out jose.JSONWebKeySet
	for _, key := range s.keys {
		out.Keys = append(out.Keys, key.Public())
	}
	return out
}

// Merge returns the keys of all sets. Who verifies a token finds its key by the
// id, and may conclude from the key what the token is good for, so it is an
// error when one id names two keys.
func Merge(sets ...jose.JSONWebKeySet) (out jose.JSONWebKeySet, err error) {
	for _, set := range sets {
		for _, key := range set.Keys {
			known := out.Key(key.KeyID)
			if len(known) == 0 {
				out.Keys = append(out.Keys, key)
			} else if public, ok := key.Key.(*rsa.PublicKey); !ok || !public.Equal(known[0].Key) {
				return jose.JSONWebKeySet{}, fmt.Errorf("two keys have the id %q", key.KeyID)
			}
		}
	}
	return out, nil
}

// Covers tells whether a set has all of the other keys.
func Covers(set, others jose.JSONWebKeySet) bool {
	return !slices.ContainsFunc(others.Keys, func(key jose.JSONWebKey) bool { return len(set.Key(key.KeyID)) == 0 })
}

// Verify checks the signature and returns the claims as they are. The caller
// checks what they say.
func (s *Set) Verify(token string) (typ string, claims json.RawMessage, err error) {
	return Verify(s.Public(), token)
}

// Verify is Set.Verify for a set of public keys.
func Verify(set jose.JSONWebKeySet, token string) (typ string, claims json.RawMessage, err error) {
	parsed, err := jose.ParseSignedCompact(token, []jose.SignatureAlgorithm{Algorithm})
	if err != nil {
		return "", nil, err
	}
	header := parsed.Signatures[0].Protected
	candidates := set.Keys
	if header.KeyID != "" {
		candidates = set.Key(header.KeyID)
	}
	for _, key := range candidates {
		if payload, err := parsed.Verify(key); err == nil {
			typ, _ := header.ExtraHeaders[jose.HeaderType].(string)
			return typ, payload, nil
		}
	}
	return "", nil, errors.New("no key matches the signature")
}
