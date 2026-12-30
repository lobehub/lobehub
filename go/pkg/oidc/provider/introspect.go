package provider

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// presented reads the token that a client asks about, on the introspection and
// revocation endpoints.
func (r *request) presented(what string) (*store.Token, error) {
	values, err := form(r.r)
	if err != nil {
		return nil, err
	}
	names := append([]string{"token", "token_type_hint"}, clientAuthParams...)
	r.params = pick(values, names...)
	if err := r.authenticate(); err != nil {
		return nil, err
	}
	if err := r.params.repeated(names); err != nil {
		return nil, err
	}
	if err := r.params.require("token"); err != nil {
		return nil, err
	}
	token := r.params.get("token")
	if structured(token) {
		return nil, protocolError("unsupported_token_type", "Structured JWT Tokens cannot be "+what+" via the "+r.route+"_endpoint")
	}

	kinds := []string{store.AccessToken, store.ClientCredentials, store.RefreshToken}
	switch r.params.get("token_type_hint") {
	case "refresh_token", "urn:ietf:params:oauth:token-type:refresh_token":
		kinds = []string{store.RefreshToken, store.AccessToken, store.ClientCredentials}
	}
	ctx := r.r.Context()
	for _, kind := range kinds {
		found, err := r.store.Token(ctx, kind, token)
		if err != nil {
			return nil, err
		}
		if found == nil {
			continue
		}
		if found.ExpiresWithSession {
			if alive, err := r.sessionAlive(ctx, found); err != nil {
				return nil, err
			} else if !alive {
				return nil, nil
			}
		}
		return found, nil
	}
	return nil, nil
}

// structured tells whether a value is a JWT, which this service does not keep.
func structured(token string) bool {
	first, _, _ := strings.Cut(token, ".")
	raw, err := base64.RawURLEncoding.DecodeString(first)
	if err != nil {
		return false
	}
	var header map[string]any
	return json.Unmarshal(raw, &header) == nil && header != nil
}

// introspect tells a client about a token (RFC 7662).
func (r *request) introspect() error {
	r.noStore()
	token, err := r.presented("introspected")
	if err != nil {
		return err
	}
	answer, err := r.describeToken(token)
	if err != nil {
		return err
	}
	return r.json(http.StatusOK, answer)
}

func (r *request) describeToken(token *store.Token) (map[string]any, error) {
	inactive := map[string]any{"active": false}
	if token == nil {
		return inactive, nil
	}
	ctx := r.r.Context()
	// The row names the owner of the app, but the token acts for no user.
	ofApp := token.Kind == store.ClientCredentials
	if token.GrantID != "" {
		grant, err := r.store.Grant(ctx, token.GrantID)
		if err != nil {
			return nil, err
		}
		if grant == nil || grant.ClientID != token.ClientID || !ofApp && grant.AccountID != token.AccountID {
			return inactive, nil
		}
		r.grant = grant
	}
	if token.ClientID != r.client.ID {
		if r.client.AuthMethod == "none" {
			return inactive, nil
		}
		client, err := r.Client(ctx, token.ClientID)
		if err != nil {
			return nil, err
		}
		if client == nil {
			return inactive, nil
		}
	}

	rules, err := r.currentRules()
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	for name, value := range token.Extra {
		out[name] = value
	}
	out["active"], out["client_id"], out["iss"] = true, token.ClientID, rules.Issuer
	out["exp"], out["iat"] = token.Expires, token.IssuedAt
	if token.AccountID != "" && !ofApp {
		out["sub"] = token.AccountID
	}
	if token.SessionID != "" {
		out["sid"] = token.SessionID
	}
	if len(token.Audience) > 0 {
		out["aud"] = token.Audience
	}
	if token.Scope != nil && *token.Scope != "" {
		out["scope"] = *token.Scope
	}
	if token.KeyThumbprint != "" {
		out["cnf"] = map[string]string{"jkt": token.KeyThumbprint}
	}
	if token.Kind != store.RefreshToken {
		out["token_type"] = "Bearer"
		if token.KeyThumbprint != "" {
			out["token_type"] = "DPoP"
		}
	}
	return out, nil
}

// revoke ends a token (RFC 7009). A refresh token stands for the whole
// authorization, so that ends with it.
func (r *request) revoke() error {
	token, err := r.presented("revoked")
	if err != nil {
		return err
	}
	done := func() error {
		r.w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		r.status, r.page = http.StatusOK, []byte{}
		return nil
	}
	if token == nil {
		return done()
	}
	if token.ClientID != r.client.ID {
		if r.client.AuthMethod == "none" {
			return done()
		}
		return invalidRequest("client is not authorized to revoke the presented token")
	}
	// The token goes together with the others of its grant. A client that has to
	// ask again must find it.
	ctx := r.r.Context()
	switch {
	case token.GrantID != "" && token.Kind == store.RefreshToken:
		err = r.revokeGrant(token.GrantID, token.ClientID)
	case token.GrantID != "" && token.Kind == store.AccessToken:
		err = r.store.DeleteTokensOfGrant(ctx, token.GrantID)
	default:
		err = r.store.DeleteToken(ctx, token.Kind, token.ID)
	}
	if err != nil {
		return err
	}
	return done()
}
