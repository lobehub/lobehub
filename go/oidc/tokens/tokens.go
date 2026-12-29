// Package tokens issues the tokens that LobeHub's services show each other. A
// caller cannot make up a token: every kind is registered with its claims, its
// lifetime and who may ask for it.
package tokens

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/keys"
	"github.com/lobehub/lobehub/go/verify"
)

// ErrUnknownType and ErrCaller are about the request. Every other error of
// Issue says what is wrong with the claims.
var (
	ErrUnknownType = errors.New("no such token type")
	ErrCaller      = errors.New("this caller may not ask for the token type")
)

// Registry has the kinds of internal tokens, by name.
type Registry struct {
	types map[string]business.TokenType
	keys  jose.JSONWebKeySet
	now   func() time.Time
}

// reserved claims are only set by the service.
var reserved = []string{"aud", "exp", "iat", "iss", "jti", "nbf", "purpose", "sub"}

func New(deployment business.Deployment, change func(business.Deployment, map[string]business.TokenType) error) (*Registry, error) {
	r := &Registry{types: builtinTypes(deployment), now: time.Now}
	if err := change(deployment, r.types); err != nil {
		return nil, err
	}
	for name, it := range r.types {
		if err := check(it); err != nil {
			return nil, fmt.Errorf("token type %s: %w", name, err)
		}
		for _, variant := range variants(it) {
			// The main service trusts a key that is not the deployment's own only for
			// tokens that say what they are (src/libs/oidc-provider/tokenKeys.ts).
			if (variant.Issuer != InternalIssuer || variant.Purpose == "") && !keys.Covers(deployment.Keys.Public(), variant.Keys.Public()) {
				return nil, fmt.Errorf("token type %s: a key of its own needs the issuer %s and a purpose", name, InternalIssuer)
			}
			var err error
			if r.keys, err = keys.Merge(r.keys, variant.Keys.Public()); err != nil {
				return nil, fmt.Errorf("token type %s: %w", name, err)
			}
		}
	}
	return r, nil
}

// variants returns the rules that valid tokens of a type can follow.
func variants(it business.TokenType) []business.TokenType {
	if it.Next == nil {
		return []business.TokenType{it}
	}
	return []business.TokenType{*it.Next, it}
}

// check finds a mistake in a registration at the start instead of in a token.
func check(it business.TokenType) error {
	named := it.Audiences != nil
	switch {
	case it.Keys == nil:
		return errors.New("it has no keys")
	case (it.Next == nil) != (it.UseNext == nil):
		return errors.New("Next and UseNext belong together")
	case len(it.Callers) == 0:
		return errors.New("nobody may ask for it")
	case it.TTL <= 0 || it.TTL > it.MaxTTL:
		return errors.New("the lifetime is not between zero and the maximum")
	case named && it.Audience != "" || named != slices.Contains(it.Required, "aud"):
		return errors.New(`"aud" is either registered or named by the caller`)
	}
	claims := slices.Concat(it.Required, it.Optional, slices.Collect(maps.Keys(it.Fixed)))
	for i, name := range claims {
		if slices.Contains(claims[:i], name) {
			return fmt.Errorf("the claim %s is listed twice", name)
		}
		if slices.Contains(reserved, name) && !(named && name == "aud") {
			return fmt.Errorf("the claim %s is set by the service", name)
		}
	}
	if _, err := json.Marshal(it.Fixed); err != nil {
		return fmt.Errorf("the fixed claims: %w", err)
	}
	if it.Next == nil {
		return nil
	}
	if it.Next.Next != nil {
		return errors.New("Next has a Next")
	}
	if err := check(*it.Next); err != nil {
		return fmt.Errorf("next: %w", err)
	}
	return nil
}

// Keys returns the public keys of every type.
func (r *Registry) Keys() jose.JSONWebKeySet { return r.keys }

// Request asks for a token.
type Request struct {
	Caller  string
	Type    string
	Subject string
	Claims  map[string]any
	// TTL is the default of the type when nil.
	TTL *time.Duration
}

// Issue signs a token.
func (r *Registry) Issue(q Request) (token string, expires time.Time, err error) {
	it, ok := r.types[q.Type]
	if !ok {
		return "", expires, ErrUnknownType
	}
	if it.Next != nil && it.UseNext() {
		it = *it.Next
	}
	if !slices.Contains(it.Callers, q.Caller) {
		return "", expires, ErrCaller
	}
	ttl := it.TTL
	if q.TTL != nil {
		ttl = *q.TTL
	}
	if ttl <= 0 || ttl > it.MaxTTL {
		return "", expires, fmt.Errorf("the lifetime has to be positive and at most %s", it.MaxTTL)
	}
	if err := checkClaims(it, q); err != nil {
		return "", expires, err
	}

	now := r.now()
	expires = time.Unix(now.Add(ttl).Unix(), 0)
	claims := map[string]any{}
	maps.Copy(claims, it.Fixed)
	maps.Copy(claims, q.Claims)
	for name, value := range map[string]string{
		"aud": it.Audience, "iss": it.Issuer, "purpose": it.Purpose, "sub": q.Subject,
	} {
		if value != "" {
			claims[name] = value
		}
	}
	if it.ID {
		claims["jti"] = rand.Text()
	}
	claims["iat"], claims["exp"] = now.Unix(), expires.Unix()
	token, err = it.Keys.Sign(it.Header, claims)
	return token, expires, err
}

func checkClaims(it business.TokenType, q Request) error {
	if it.Subject != (q.Subject != "") {
		if it.Subject {
			return errors.New("the subject is missing")
		}
		return errors.New("the token has no subject")
	}
	for _, name := range it.Required {
		if value := q.Claims[name]; value == nil || value == "" {
			return fmt.Errorf("the claim %s is missing", name)
		}
	}
	for name := range q.Claims {
		if !slices.Contains(it.Required, name) && !slices.Contains(it.Optional, name) {
			return fmt.Errorf("the type has no claim %q", name)
		}
	}
	if it.Audiences != nil {
		if audience, _ := q.Claims["aud"].(string); !it.Audiences(audience) {
			return errors.New("the audience is not allowed")
		}
	}
	if it.Check != nil {
		return it.Check(q.Subject, q.Claims)
	}
	return nil
}

// Check returns the claims of a valid token of the type, or an error with
// verify.ErrInvalid.
func (r *Registry) Check(name, token string) (claims verify.Claims, err error) {
	it, ok := r.types[name]
	if !ok {
		return nil, ErrUnknownType
	}
	for _, variant := range variants(it) {
		if claims, err = r.checkAs(variant, token); err == nil {
			return claims, nil
		}
	}
	return nil, err
}

func (r *Registry) checkAs(it business.TokenType, token string) (verify.Claims, error) {
	expect := verify.Expect{
		Issuer: it.Issuer, Audience: it.Audience, Purpose: it.Purpose,
		Subject: it.Subject, Claims: it.Required,
	}
	if it.Audiences != nil {
		var named struct {
			Audience string `json:"aud"`
		}
		if _, raw, err := it.Keys.Verify(token); err == nil {
			_ = json.Unmarshal(raw, &named)
		}
		expect.Audience = named.Audience
		if !it.Audiences(expect.Audience) {
			return nil, fmt.Errorf("%w: aud is another one", verify.ErrInvalid)
		}
	}
	claims, err := verify.Token(it.Keys.Public(), token, r.now(), expect)
	if err != nil {
		return nil, err
	}
	for fixed, value := range it.Fixed {
		if !sameJSON(claims[fixed], value) {
			return nil, fmt.Errorf("%w: %s is another one", verify.ErrInvalid, fixed)
		}
	}
	return claims, nil
}

// sameJSON compares a claim of a token with one that is written in Go.
func sameJSON(a, b any) bool {
	left, err := json.Marshal(a)
	right, failed := json.Marshal(b)
	return err == nil && failed == nil && bytes.Equal(left, right)
}

// Accepted describes tokens that a service has accepted.
type Accepted struct {
	Issuer    string
	Audiences []string
	Purpose   string
}

// Problem says why a stricter check would refuse the tokens, or "" when it
// would not. The issuers and audiences are those of logins. Today a service
// accepts every token with a valid signature that it does not know to be for
// something else.
func (r *Registry) Problem(it Accepted, issuers, audiences []string) string {
	if it.Purpose != "" {
		types := slices.Collect(maps.Values(r.types))
		at := slices.IndexFunc(types, func(t business.TokenType) bool { return t.Purpose == it.Purpose })
		if at < 0 {
			return "purpose-unknown"
		}
		issuers, audiences = []string{InternalIssuer}, nil
		for _, variant := range variants(types[at]) {
			audiences = append(audiences, variant.Audience)
		}
	}
	switch {
	case it.Issuer == "":
		return "issuer-missing"
	case !slices.Contains(issuers, it.Issuer):
		return "issuer-unknown"
	case len(it.Audiences) == 0:
		return "audience-missing"
	case !slices.ContainsFunc(it.Audiences, func(audience string) bool { return slices.Contains(audiences, audience) }):
		return "audience-unknown"
	}
	return ""
}

// Callers says who may ask for which type.
func (r *Registry) Callers() map[string][]string {
	out := map[string][]string{}
	for name, it := range r.types {
		for _, variant := range variants(it) {
			out[name] = append(out[name], variant.Callers...)
		}
		slices.Sort(out[name])
		out[name] = slices.Compact(out[name])
	}
	return out
}
