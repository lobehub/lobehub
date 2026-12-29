package provider

import (
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"slices"
	"strings"
	"unicode/utf16"

	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
	"github.com/lobehub/lobehub/go/pkg/oidc/store/db"
)

// An app can register itself (RFC 7591) with a token that a user created for
// it. That user owns the app and manages it on LobeHub's settings page.

const (
	maxRedirects  = 20
	maxClientName = 64
)

var openIDScopes = []string{"openid", "profile", "email", "offline_access"}

// limits are what a client may declare.
func (p *Provider) limits() clients.Limits {
	return clients.Limits{Scopes: p.scopes, GrantTypes: p.grantTypes()}
}

func (p *Provider) grantTypes() []string {
	grants := []string{"implicit", clients.GrantAuthorizationCode, clients.GrantRefreshToken}
	if p.config.Flags.ClientCredentials {
		grants = append(grants, clients.GrantClientCredentials)
	}
	return append(grants, clients.GrantDeviceCode)
}

func invalidMetadata(description string) *Error {
	code := "invalid_client_metadata"
	if strings.HasPrefix(description, "redirect_uris") {
		code = "invalid_redirect_uri"
	}
	return protocolError(code, description)
}

func (p *Provider) parseMetadata(given clients.Metadata, limits clients.Limits) (*clients.Client, clients.Metadata, error) {
	client, metadata, err := clients.Parse(given, limits)
	var mistake clients.MetadataError
	if errors.As(err, &mistake) {
		return nil, nil, invalidMetadata(mistake.Error())
	}
	return client, metadata, err
}

func (r *request) register() error {
	r.noStore()
	given, err := r.jsonBody()
	if err != nil {
		return err
	}
	return withChallenge(false, func(r *request) error { return r.createClient(given) })(r)
}

func (r *request) jsonBody() (clients.Metadata, error) {
	out := clients.Metadata{}
	if kind := r.r.Header.Get("Content-Type"); kind != "" {
		if media, _, err := mime.ParseMediaType(kind); err != nil || media != "application/json" {
			return nil, invalidRequest("only application/json content-type bodies are supported on %s %s", r.r.Method, r.r.URL.Path)
		}
		data, err := body(r.r)
		if err != nil {
			return nil, err
		}
		var parsed any
		if json.Unmarshal(data, &parsed) != nil {
			return nil, invalidRequest("failed to parse the request body")
		}
		object, ok := parsed.(map[string]any)
		if !ok {
			return nil, invalidRequest("client registration request must be a JSON object")
		}
		out = object
	}
	return out, nil
}

func (r *request) createClient(given clients.Metadata) error {
	ctx := r.r.Context()
	token, err := r.bearer(false)
	if err != nil {
		return err
	}
	found, err := r.store.HasRegistrationToken(ctx, token)
	if err != nil {
		return err
	}
	if !found {
		return invalidToken("initial access token not found")
	}
	// A new app only uses the service's own domain, so it registers there, too.
	if err := r.requirePublicURL(); err != nil {
		return err
	}

	given["client_id"] = "lcd_" + random(18)
	given["client_id_issued_at"] = float64(now())
	delete(given, "client_secret")
	delete(given, "client_secret_expires_at")
	if given.NeedsSecret() {
		given["client_secret"] = "lcs_" + random(32)
		given["client_secret_expires_at"] = float64(0)
	}
	if _, ok := given["scope"]; !ok {
		// Without scopes the app could ask for all of them, and the consent page
		// would list what its tokens can never do.
		given["scope"] = strings.Join(openIDScopes, " ")
	}
	// Checked before the token is used up, so that the app can correct itself.
	if err := r.checkRegistration(given); err != nil {
		return err
	}
	client, metadata, err := r.parseMetadata(given, r.limits())
	if err != nil {
		// Node uses up the token before it checks this.
		return errors.Join(err, r.store.DeleteToken(ctx, store.AccessToken, token))
	}
	text := func(value string) *string {
		if value == "" {
			return nil
		}
		return &value
	}
	row := db.CreateClientParams{
		ID: client.ID, Name: client.Name,
		RedirectUris: orEmpty(client.RedirectURIs), Grants: orEmpty(client.GrantTypes), ResponseTypes: orEmpty(client.ResponseTypes),
		Scopes:                  strings.Split(client.Scope, " "),
		TokenEndpointAuthMethod: &client.AuthMethod, ApplicationType: &client.ApplicationType,
		ClientUri: text(client.URI), LogoUri: text(client.LogoURI), PolicyUri: text(client.PolicyURI), TosUri: text(client.TosURI),
		Enabled: pointer(!r.config.Flags.RegistrationApproval), AtPublicUrl: r.config.Deployment.PublicURL != nil,
	}
	if client.Secret != "" {
		row.ClientSecret = pointer(r.config.Vault.Encrypt(client.Secret))
	}
	if first, err := r.store.Register(ctx, token, row); err != nil {
		return err
	} else if !first {
		return invalidToken("initial access token is already used")
	}
	return r.json(http.StatusCreated, metadata)
}

func orEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

// readClient would return the registration, but LobeHub gives no app the token
// for that.
func (r *request) readClient() error {
	r.noStore()
	if _, err := r.bearer(false); err != nil {
		return err
	}
	return invalidToken("registration access token not found")
}

// checkRegistration applies the rules for an app from an unknown party.
func (r *request) checkRegistration(given clients.Metadata) error {
	name, _ := given["client_name"].(string)
	if strings.TrimSpace(name) == "" || len(utf16.Encode([]rune(name))) > maxClientName {
		return invalidMetadata(fmt.Sprintf("client_name is required and must be at most %d characters", maxClientName))
	}
	// Each of these makes the service call an address that a stranger picked.
	for _, field := range []string{"backchannel_logout_uri", "jwks", "jwks_uri", "request_uris", "sector_identifier_uri"} {
		if _, ok := given[field]; ok {
			return invalidMetadata(field + " is not supported for registered clients")
		}
	}
	for _, field := range []string{"client_uri", "logo_uri", "policy_uri", "tos_uri"} {
		if value, ok := given[field]; ok {
			if u := clients.ParseURL(fmt.Sprint(value)); u == nil || u.Scheme != "https" {
				return invalidMetadata(field + " must be https")
			}
		}
	}
	for _, field := range []string{"redirect_uris", "post_logout_redirect_uris"} {
		uris := texts(given[field])
		if len(uris) > maxRedirects {
			return invalidMetadata(fmt.Sprintf("%s must not list more than %d entries", field, maxRedirects))
		}
		for _, uri := range uris {
			if issue := clients.RedirectIssue(uri); issue != "" {
				return invalidMetadata(fmt.Sprintf("%s entry is not allowed (%s): %s", field, issue, uri))
			}
		}
	}

	grants := []string{clients.GrantAuthorizationCode}
	if value, ok := given["grant_types"]; ok && value != nil {
		grants = texts(value)
	}
	method := "client_secret_basic"
	if value := given["token_endpoint_auth_method"]; value != nil {
		method = fmt.Sprint(value)
	}
	confidential := method == "client_secret_basic" || method == "client_secret_post"
	if method != "none" && !confidential {
		return invalidMetadata("token_endpoint_auth_method must be none, client_secret_basic or client_secret_post")
	}
	allowed := r.grantTypes()
	for _, grant := range grants {
		if grant == "implicit" || !slices.Contains(allowed, grant) {
			return invalidMetadata("grant_types value is not allowed: " + grant)
		}
	}
	forItself := slices.Contains(grants, clients.GrantClientCredentials)
	if forItself && !confidential {
		return invalidMetadata("client_credentials requires a confidential client (client_secret_basic or client_secret_post)")
	}
	scope, _ := given["scope"].(string)
	scopes := strings.Fields(scope)
	acts := false
	for _, it := range scopes {
		api := r.config.Flags.APIScopes && slices.Contains(apiScopes, it)
		if !api && !slices.Contains(openIDScopes, it) {
			return invalidMetadata("scope value is not allowed: " + it)
		}
		acts = acts || api
	}
	if forItself && !acts {
		return invalidMetadata("a client_credentials client must register the API scopes it needs in scope")
	}
	return nil
}

// texts reads one value or a list, whatever was sent.
func texts(value any) []string {
	values, ok := value.([]any)
	if !ok {
		if value == nil {
			return nil
		}
		values = []any{value}
	}
	out := make([]string, len(values))
	for i, it := range values {
		out[i] = fmt.Sprint(it)
	}
	return out
}
