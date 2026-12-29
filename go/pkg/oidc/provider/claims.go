package provider

import (
	"encoding/json"
	"slices"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// supportedClaims are in the order of the metadata.
var supportedClaims = []string{"sub", "name", "picture", "email", "email_verified", "sid", "auth_time", "iss"}

// requested reads which claims a client asked for by name. Only the service
// itself writes them today, for an authorization with max_age.
func requested(claims json.RawMessage, use string, grant *store.Grant) []string {
	var asked map[string]map[string]any
	if len(claims) == 0 || json.Unmarshal(claims, &asked) != nil {
		return nil
	}
	var out []string
	for name := range asked[use] {
		always := slices.Contains([]string{"sub", "sid", "auth_time", "acr", "amr", "iss"}, name)
		if always || grant.OpenID != nil && slices.Contains(grant.OpenID.Claims, name) {
			out = append(out, name)
		}
	}
	return out
}

// claims returns what a client may learn about the account.
func (a *Account) claims(scopes []string) map[string]any {
	out := map[string]any{"sub": a.ID}
	if slices.Contains(scopes, "profile") {
		out["name"], out["picture"] = a.Name, a.Picture
	}
	if slices.Contains(scopes, "email") {
		out["email"], out["email_verified"] = a.Email, a.EmailVerified
	}
	return out
}

// idToken creates the ID token, or "" when the grant is not for OpenID.
func (r *request) idToken(source *store.Token, asked []string, extra ...pair) (string, error) {
	var scopes []string
	for _, scope := range r.grant.Scopes() {
		if slices.Contains(asked, scope) {
			scopes = append(scopes, scope)
		}
	}
	if !slices.Contains(scopes, "openid") {
		return "", nil
	}
	rules, err := r.currentRules()
	if err != nil {
		return "", err
	}
	claims := r.account.claims(scopes)
	for _, name := range requested(source.Claims, "id_token", r.grant) {
		if name == "auth_time" && source.AuthTime != 0 {
			claims[name] = source.AuthTime
		}
	}
	if source.Nonce != "" {
		claims["nonce"] = source.Nonce
	}
	if source.SessionID != "" {
		claims["sid"] = source.SessionID
	}
	for _, it := range extra {
		claims[it.name] = it.value
	}
	claims["aud"] = r.client.ID
	claims["iat"], claims["exp"] = now(), now()+int64(idTokenTTL.Seconds())
	claims["iss"] = rules.Issuer
	return rules.Keys.Sign("", claims)
}
