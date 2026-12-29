package provider

import (
	"context"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

type grantHandler struct {
	params []string
	handle func(*request) error
}

func (p *Provider) grantHandlers() map[string]grantHandler {
	out := map[string]grantHandler{
		clients.GrantAuthorizationCode: {[]string{"code", "code_verifier", "redirect_uri"}, (*request).exchangeCode},
		clients.GrantRefreshToken:      {[]string{"refresh_token", "scope"}, (*request).refresh},
		clients.GrantDeviceCode:        {[]string{"device_code"}, (*request).exchangeDeviceCode},
	}
	if p.config.Flags.ClientCredentials {
		out[clients.GrantClientCredentials] = grantHandler{[]string{"scope"}, (*request).clientCredentials}
	}
	return out
}

func (r *request) path() string {
	path := strings.TrimSuffix(r.r.URL.Path, "/")
	if below, ok := cutPrefixFold(path, "/oidc"); ok && r.entry.Forwarded {
		return below
	}
	return path
}

// token is the token endpoint.
func (r *request) token() error {
	r.noStore()
	values, err := form(r.r)
	if err != nil {
		return err
	}
	handlers := r.grantHandlers()
	allowed := append([]string{"grant_type", "resource"}, clientAuthParams...)
	for _, handler := range handlers {
		allowed = append(allowed, handler.params...)
	}
	r.params = pick(values, allowed...)
	if err := r.authenticate(); err != nil {
		return err
	}
	if err := r.params.repeated([]string{"grant_type"}); err != nil {
		return err
	}
	grantType := r.params.get("grant_type")
	handler, supported := handlers[grantType]
	if supported {
		r.params = pickAgain(r.params, append(append([]string{"grant_type", "resource"}, clientAuthParams...), handler.params...))
	}
	if err := r.params.require("grant_type"); err != nil {
		return err
	}
	if !supported {
		return protocolError("unsupported_grant_type", "unsupported grant_type requested")
	}
	if !r.client.AllowsGrant(grantType) {
		return protocolError("unauthorized_client", "requested grant type is not allowed for this client")
	}
	if err := r.params.repeated(handler.params); err != nil {
		return err
	}
	if r.params.has("scope") && !scopeSyntax.MatchString(r.params.get("scope")) {
		return invalidScope("scope contains invalid characters", "")
	}
	return handler.handle(r)
}

func pickAgain(params Params, allowed []string) Params {
	out := Params{}
	for name, value := range params {
		if slices.Contains(allowed, name) {
			out[name] = value
		}
	}
	return out
}

// issuer is the issuer that this request sees: the one of the grant when there
// is one, else the one of the domain. It is for what has no better answer when
// the rules cannot be looked up, such as an error or a counter.
func (r *request) issuer() string {
	rules, err := r.currentRules()
	if err != nil {
		return r.base
	}
	return rules.Issuer
}

func (r *request) currentRules() (business.Rules, error) {
	if r.grant != nil {
		return r.rules.ForRefresh(r.r.Context(), r.grant)
	}
	return r.rules.ForNewGrant(r.r.Context(), r.entry, r.client)
}

// source finds the code that a client wants to exchange.
func (r *request) source(kind, id, label string) (*store.Token, error) {
	found, err := r.store.Token(r.r.Context(), kind, id)
	if err != nil {
		return nil, err
	}
	if found == nil {
		return nil, invalidGrant(label + " not found")
	}
	if found.ExpiresWithSession {
		if alive, err := r.sessionAlive(r.r.Context(), found); err != nil {
			return nil, err
		} else if !alive {
			return nil, invalidGrant(label + " not found")
		}
	}
	if found.ClientID != r.client.ID {
		return nil, invalidGrant("client mismatch")
	}
	return found, nil
}

// useGrant loads the grant behind a token.
func (r *request) useGrant(id string) error {
	grant, err := r.store.Grant(r.r.Context(), id)
	if err != nil {
		return err
	}
	if grant == nil {
		return invalidGrant("grant not found")
	}
	if grant.ClientID != r.client.ID {
		return invalidGrant("client mismatch")
	}
	r.grant = grant
	return nil
}

// useAccount checks that the user of a token still exists.
func (r *request) useAccount(id, label string) error {
	account, err := r.host.Account(r.r.Context(), id)
	if err != nil {
		return err
	}
	if account == nil {
		return invalidGrant(label + " invalid (referenced account not found)")
	}
	if id != r.grant.AccountID {
		return invalidGrant("accountId mismatch")
	}
	r.account = account
	return nil
}

var verifierCharacters = regexp.MustCompile(`^[\w.\-~]*$`)

func checkVerifierFormat(value, name string) error {
	switch {
	case len(value) < 43:
		return invalidRequest("%s must be a string with a minimum length of 43 characters", name)
	case len(value) > 128:
		return invalidRequest("%s must be a string with a maximum length of 128 characters", name)
	case !verifierCharacters.MatchString(value):
		return invalidRequest("%s contains invalid characters", name)
	}
	return nil
}

func checkVerifier(verifier string, code *store.Token) error {
	if verifier != "" {
		if err := checkVerifierFormat(verifier, "code_verifier"); err != nil {
			return err
		}
		if code.CodeChallenge == "" {
			return invalidRequest("code_verifier must not be provided without a code_challenge")
		}
	}
	switch {
	case code.CodeChallenge == "":
		return nil
	case verifier == "":
		return invalidGrant("code_verifier must be provided")
	case code.CodeChallengeMethod != "S256":
		return invalidGrant("unsupported code_challenge_method")
	case hash(verifier) != code.CodeChallenge:
		return invalidGrant("code_verifier does not match code_challenge")
	}
	return nil
}

func (r *request) exchangeCode() error {
	if err := r.params.require("code"); err != nil {
		return err
	}
	key, err := r.grantProof()
	if err != nil {
		return err
	}
	code, err := r.source(store.AuthorizationCode, r.params.get("code"), "authorization code")
	if err != nil {
		return err
	}
	if err := r.useGrant(code.GrantID); err != nil {
		return err
	}
	if err := checkVerifier(r.params.get("code_verifier"), code); err != nil {
		return err
	}
	if code.CodeChallenge == "" {
		if !r.params.has("redirect_uri") && len(r.client.RedirectURIs) == 1 {
			r.params["redirect_uri"] = r.client.RedirectURIs[0]
		}
		if err := r.params.require("redirect_uri"); err != nil {
			return err
		}
	}
	if r.params.has("redirect_uri") && r.params.get("redirect_uri") != code.RedirectURI {
		return invalidGrant("authorization code redirect_uri mismatch")
	}
	return r.issue(code, "authorization_code", "authorization code", key)
}

func (r *request) exchangeDeviceCode() error {
	if err := r.params.require("device_code"); err != nil {
		return err
	}
	key, err := r.grantProof()
	if err != nil {
		return err
	}
	code, err := r.source(store.DeviceCode, r.params.get("device_code"), "device code")
	if err != nil {
		return err
	}
	if code.AccountID == "" && code.Error == "" {
		return protocolError("authorization_pending", "authorization request is still pending as the end-user hasn't yet completed the user interaction steps")
	}
	if code.Error != "" {
		if _, err := r.store.Redeem(r.r.Context(), code, nil); err != nil {
			return err
		}
		return protocolError(code.Error, code.ErrorDescription)
	}
	if err := r.useGrant(code.GrantID); err != nil {
		return err
	}
	return r.issue(code, "device_code", "device code", key)
}

// tokens is what the client gets.
type tokens struct {
	AccessToken  string  `json:"access_token"`
	ExpiresIn    int64   `json:"expires_in"`
	IDToken      string  `json:"id_token,omitempty"`
	RefreshToken string  `json:"refresh_token,omitempty"`
	Scope        *string `json:"scope,omitempty"`
	TokenType    string  `json:"token_type"`
}

// issue exchanges a code for the first tokens of a grant.
func (r *request) issue(code *store.Token, grantType, label, key string) error {
	ctx := r.r.Context()
	if err := r.useAccount(code.AccountID, label); err != nil {
		return err
	}
	if code.CodeKeyThumbprint != "" && key == "" {
		return invalidGrant("missing DPoP proof JWT")
	}
	if code.CodeKeyThumbprint != "" && code.CodeKeyThumbprint != key {
		return invalidGrant("DPoP proof key thumbprint does not match dpop_jkt")
	}
	access := &store.Token{
		AccountID:          code.AccountID,
		ClientID:           r.client.ID,
		GrantID:            code.GrantID,
		GrantType:          grantType,
		SessionUID:         code.SessionUID,
		SessionID:          code.SessionID,
		ExpiresWithSession: code.ExpiresWithSession,
		KeyThumbprint:      key,
	}
	answer, err := r.accessToken(ctx, access, code, code.Scopes())
	if err != nil {
		return err
	}
	var refresh *store.Token
	if r.client.AllowsGrant(clients.GrantRefreshToken) &&
		(slices.Contains(code.Scopes(), "offline_access") || r.client.ID == ExtensionClientID) {
		refresh = &store.Token{
			Meta:               meta(store.RefreshToken, newID(), refreshTokenTTL),
			AccountID:          code.AccountID,
			ACR:                code.ACR,
			AMR:                code.AMR,
			AuthTime:           code.AuthTime,
			Claims:             code.Claims,
			ClientID:           r.client.ID,
			ExpiresWithSession: code.ExpiresWithSession,
			GrantID:            code.GrantID,
			GrantType:          grantType,
			Nonce:              code.Nonce,
			Resource:           code.Resource,
			Rotations:          pointer(0),
			Scope:              code.Scope,
			SessionUID:         code.SessionUID,
			SessionID:          code.SessionID,
		}
		refresh.InitialIssuedAt = refresh.IssuedAt
		if r.client.AuthMethod == "none" {
			// A stolen token is worthless without the key. Clients with a secret
			// are protected by that.
			refresh.KeyThumbprint = key
		}
		answer.RefreshToken = refresh.ID
	}
	if answer.IDToken, err = r.idToken(code, code.Scopes()); err != nil {
		return err
	}
	// Last, so that the client can bring the code again when something before
	// this could not answer.
	if first, err := r.store.Redeem(ctx, code, refresh); err != nil {
		return err
	} else if !first {
		return invalidGrant(label + " already used")
	}
	r.count(ctx, "login")
	return r.json(200, answer)
}

func (r *request) refresh() error {
	ctx := r.r.Context()
	if err := r.params.require("refresh_token"); err != nil {
		return err
	}
	key, err := r.grantProof()
	if err != nil {
		return err
	}
	old, err := r.source(store.RefreshToken, r.params.get("refresh_token"), "refresh token")
	if err != nil {
		return err
	}
	if err := r.useGrant(old.GrantID); err != nil {
		return err
	}
	scopes := old.Scopes()
	if r.params.has("scope") {
		asked := r.params.scopes()
		missing := slices.DeleteFunc(slices.Clone(asked), func(scope string) bool { return slices.Contains(scopes, scope) })
		if len(missing) > 0 {
			return invalidScope("refresh token missing requested "+plural("scope", len(missing)), strings.Join(missing, " "))
		}
		scopes = asked
	}
	if old.KeyThumbprint != "" && old.KeyThumbprint != key {
		return invalidGrant("failed jkt verification")
	}
	if err := r.useAccount(old.AccountID, "refresh token"); err != nil {
		return err
	}
	grantType := old.GrantType
	if grantType != "" && !strings.HasSuffix(grantType, clients.GrantRefreshToken) {
		grantType += " " + clients.GrantRefreshToken
	}
	access := &store.Token{
		AccountID:          old.AccountID,
		ClientID:           r.client.ID,
		GrantID:            old.GrantID,
		GrantType:          grantType,
		SessionUID:         old.SessionUID,
		SessionID:          old.SessionID,
		ExpiresWithSession: old.ExpiresWithSession,
		KeyThumbprint:      key,
	}
	answer, err := r.accessToken(ctx, access, old, scopes)
	if err != nil {
		return err
	}
	next := *old
	next.Meta = meta(store.RefreshToken, newID(), refreshTokenTTL)
	next.GrantType = grantType
	next.Rotations = pointer(1)
	if old.Rotations != nil {
		next.Rotations = pointer(*old.Rotations + 1)
	}
	answer.RefreshToken = next.ID
	if answer.IDToken, err = r.idToken(&next, scopes); err != nil {
		return err
	}
	// Last, so that the old token stays good when something before this could
	// not answer.
	if rotated, err := r.store.Rotate(ctx, old.ID, &next); err != nil {
		return err
	} else if !rotated {
		return invalidGrant("refresh token not found")
	}
	r.count(ctx, "refresh")
	return r.json(200, answer)
}

func (r *request) count(ctx context.Context, kind string) {
	r.slots.Usage(ctx, business.Usage{Kind: kind, ClientID: r.client.ID, Issuer: r.issuer(), Host: r.entry.Host, Count: 1})
}

// sessionAlive tells whether the session that a token depends on still has the
// same grant.
func (p *Provider) sessionAlive(ctx context.Context, token *store.Token) (bool, error) {
	session, err := p.store.SessionByUID(ctx, token.SessionUID)
	if err != nil || session == nil {
		return false, err
	}
	return session.AccountID == token.AccountID && session.GrantOf(token.ClientID) == token.GrantID, nil
}

// accessToken creates the access token for the resource that the client asks
// for, or that the code was issued for.
func (r *request) accessToken(ctx context.Context, access, source *store.Token, scopes []string) (*tokens, error) {
	asked := r.params.list("resource")
	if len(asked) == 0 {
		asked = source.Resource
	}
	if len(asked) > 1 {
		asked = []string{defaultResource(r.client)}
	}
	kind, ttl := store.AccessToken, accessTokenTTL
	if strings.HasPrefix(r.client.ID, "lca_") {
		ttl = userClientTokenTTL
	}
	if len(asked) == 0 {
		access.Meta = meta(kind, newID(), ttl)
		access.Claims = source.Claims
		access.Scope = pointer(within(r.grant.Scopes(), scopes))
		if err := r.store.SaveToken(ctx, access, ""); err != nil {
			return nil, err
		}
		r.stamp(ctx, r.client.ID)
		return answerWith(access, access.ID, source.Scope != nil && *source.Scope != ""), nil
	}
	if !slices.Contains(source.Resource, asked[0]) {
		return nil, invalidTarget("")
	}
	target, err := r.target(asked[0])
	if err != nil {
		return nil, err
	}
	if target.ttl > 0 {
		ttl = target.ttl
	}
	access.Meta = meta(kind, newID(), ttl)
	access.Audience = store.Resource{target.audience}
	access.Scope = pointer(granted(r.grant, target, scopes))
	signed, err := r.sign(access)
	if err != nil {
		return nil, err
	}
	r.stamp(ctx, r.client.ID)
	return answerWith(access, signed, source.Scope != nil && *source.Scope != ""), nil
}

func answerWith(access *store.Token, value string, scoped bool) *tokens {
	out := &tokens{AccessToken: value, ExpiresIn: access.Expires - access.IssuedAt, Scope: access.Scope, TokenType: "Bearer"}
	if !scoped && *access.Scope == "" {
		out.Scope = nil
	}
	if access.KeyThumbprint != "" {
		out.TokenType = "DPoP"
	}
	return out
}

// sign writes an access token as a JWT (RFC 9068). It is not stored: who
// receives it verifies it with the public keys.
func (r *request) sign(access *store.Token) (string, error) {
	rules, err := r.currentRules()
	if err != nil {
		return "", err
	}
	claims := map[string]any{}
	for name, value := range access.Extra {
		claims[name] = value
	}
	claims["jti"] = access.ID
	claims["sub"] = access.AccountID
	if access.AccountID == "" {
		claims["sub"] = access.ClientID
	}
	claims["iat"], claims["exp"] = access.IssuedAt, access.Expires
	if access.Scope != nil && *access.Scope != "" {
		claims["scope"] = *access.Scope
	}
	claims["client_id"] = access.ClientID
	claims["iss"] = rules.Issuer
	claims["aud"] = access.Audience
	if access.KeyThumbprint != "" {
		claims["cnf"] = map[string]string{"jkt": access.KeyThumbprint}
	}
	return rules.Keys.Sign("at+jwt", claims)
}

// grantProof returns the DPoP key that new tokens are bound to, if any.
func (r *request) grantProof() (string, error) {
	key, err := r.proof("")
	if err == nil && key == "" && r.client.ProvesPossession {
		return "", invalidGrant("DPoP proof JWT not provided")
	}
	return key, err
}

// stamp records when an app was last used. It only informs the owner, so a
// failure is not the user's problem.
func (r *request) stamp(ctx context.Context, id string) {
	if !store.Registered(id) {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	go func() {
		defer cancel()
		if err := r.store.Queries().StampClientLastUsed(ctx, id); err != nil {
			slog.WarnContext(ctx, "cannot record the use of a client", "clientId", id, "error", err)
		}
	}()
}

func (r *request) clientCredentials() error {
	ctx := r.r.Context()
	key, err := r.grantProof()
	if err != nil {
		return err
	}
	targets, err := r.targets()
	if err != nil {
		return err
	}
	scopes := r.params.scopes()
	if err := r.checkClientScopes(scopes); err != nil {
		return err
	}
	if len(targets) != 1 {
		return invalidTarget("only a single resource indicator value is supported for this grant type")
	}
	row, err := r.store.Client(ctx, r.client.ID)
	if err != nil {
		return err
	}
	if row == nil || row.UserID == nil || row.Enabled != nil && !*row.Enabled {
		return protocolError("invalid_client", "client is disabled or has no owner")
	}
	ttl := shortTTL
	if targets[0].ttl > 0 {
		ttl = targets[0].ttl
	}
	access := &store.Token{
		Meta:          meta(store.ClientCredentials, newID(), ttl),
		Audience:      store.Resource{targets[0].audience},
		ClientID:      r.client.ID,
		Extra:         map[string]any{"lobehub_owner": *row.UserID},
		KeyThumbprint: key,
		Scope:         pointer(within(scopes, strings.Fields(targets[0].scope))),
	}
	if row.WorkspaceID != nil {
		access.Extra["lobehub_workspace"] = *row.WorkspaceID
	}
	signed, err := r.sign(access)
	if err != nil {
		return err
	}
	r.count(r.r.Context(), "login")
	return r.json(200, answerWith(access, signed, false))
}

// checkClientScopes refuses known scopes that the client is not registered for.
func (r *request) checkClientScopes(scopes []string) error {
	if r.client.Scope == "" {
		return nil
	}
	allowed := strings.Fields(r.client.Scope)
	for _, scope := range scopes {
		if slices.Contains(r.scopes, scope) && !slices.Contains(allowed, scope) {
			return invalidScope("requested scope is not allowed", scope)
		}
	}
	return nil
}
