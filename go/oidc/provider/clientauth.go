package provider

import (
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/oidc/clients"
	"github.com/lobehub/lobehub/go/oidc/store/db"
)

const (
	assertionType  = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
	clockTolerance = 15 * time.Second
)

var (
	clientAuthParams     = []string{"client_id", "client_secret", "client_assertion", "client_assertion_type"}
	symmetricAlgorithms  = []jose.SignatureAlgorithm{jose.HS256}
	asymmetricAlgorithms = []jose.SignatureAlgorithm{jose.RS256, jose.PS256, jose.ES256, jose.EdDSA}
)

// registered turns a row into a client. It returns nil for one that cannot be
// used right now.
func (p *Provider) registered(row *db.OidcClient) (*clients.Client, error) {
	if row.Enabled != nil && !*row.Enabled {
		return nil, nil
	}
	// The secret of an app is created on demand. Before that nobody can use it.
	if method := row.TokenEndpointAuthMethod; method != nil && strings.HasPrefix(*method, "client_secret") &&
		(row.ClientSecret == nil || *row.ClientSecret == "") {
		return nil, nil
	}
	given := clients.Metadata{"client_id": row.ID, "client_name": row.Name, "scope": strings.Join(row.Scopes, " ")}
	for name, value := range map[string]*string{
		"application_type": row.ApplicationType, "client_uri": row.ClientUri, "logo_uri": row.LogoUri,
		"policy_uri": row.PolicyUri, "tos_uri": row.TosUri, "token_endpoint_auth_method": row.TokenEndpointAuthMethod,
	} {
		if value != nil {
			given[name] = *value
		}
	}
	for name, values := range map[string][]string{
		"grant_types": row.Grants, "redirect_uris": row.RedirectUris, "response_types": row.ResponseTypes,
	} {
		list := make([]any, len(values))
		for i, value := range values {
			list[i] = value
		}
		given[name] = list
	}
	if row.ClientSecret != nil && *row.ClientSecret != "" {
		// Without its secret the client is refused. The stored text must never be
		// accepted in its place.
		if secret, err := p.config.Vault.Decrypt(*row.ClientSecret); err == nil {
			given["client_secret"] = secret
		}
	}
	client, _, err := p.parseMetadata(given, p.limits())
	if client != nil {
		client.IssuerSetAt = row.CreatedAt
		if row.IssuerMigratedAt != nil {
			client.IssuerSetAt = *row.IssuerMigratedAt
		}
	}
	return client, err
}

var invalidSecretCharacter = regexp.MustCompile(`[^\x20-\x7E]`)

// authenticate finds the client of a request that must prove its identity.
func (r *request) authenticate() error {
	err := r.findAuthenticated()
	if err == nil {
		return nil
	}
	answer := answerOf(err)
	if answer.Status == 401 && r.r.Header.Get("Authorization") != "" {
		r.challenge("Basic", answer)
	}
	return err
}

func (r *request) findAuthenticated() error {
	if err := r.params.repeated(clientAuthParams); err != nil {
		return err
	}
	id := r.params.get("client_id")
	name := func(value string) error {
		if id != "" && id != value {
			return invalidRequest("client_id mismatch")
		}
		id = value
		return nil
	}
	authorization := r.r.Header.Get("Authorization")
	secret, assertion := r.params.get("client_secret"), r.params.get("client_assertion")
	given := 0
	for _, value := range []string{authorization, secret, assertion} {
		if value != "" {
			given++
		}
	}
	if given > 1 {
		return invalidRequest("client authentication must only be provided using one mechanism")
	}

	methods := []string{"none"}
	switch {
	case secret != "":
		methods = []string{"client_secret_basic", "client_secret_post"}
	case authorization != "":
		methods = []string{"client_secret_basic", "client_secret_post"}
		basicID, basicSecret, err := basic(authorization)
		if err != nil {
			return err
		}
		if err := name(basicID); err != nil {
			return err
		}
		if basicSecret == "" {
			return invalidRequest("client_secret must be provided in the Authorization header")
		}
		secret = basicSecret
	case assertion != "":
		methods = []string{"client_secret_jwt", "private_key_jwt"}
		claims, err := unverified(assertion)
		if err != nil {
			return invalidRequest("invalid client_assertion format")
		}
		if claims.Subject == "" {
			return invalidClient("sub (JWT subject) must be provided in the client_assertion JWT")
		}
		if !r.params.has("client_assertion_type") {
			return invalidRequest("client_assertion_type must be provided")
		}
		if r.params.get("client_assertion_type") != assertionType {
			return invalidRequest("client_assertion_type must have value %s", assertionType)
		}
		if err := name(claims.Subject); err != nil {
			return err
		}
	}
	if id == "" {
		return invalidRequest("no client authentication mechanism provided")
	}

	client, err := r.Client(r.r.Context(), id)
	if err != nil {
		return err
	}
	if client == nil {
		return invalidClient("client not found")
	}
	if err := r.identified(client); err != nil {
		return err
	}
	if err := r.checkEntry(); err != nil {
		return err
	}
	if !slices.Contains(methods, client.AuthMethod) {
		return invalidClient("the provided authentication mechanism does not match the registered client authentication method")
	}
	switch client.AuthMethod {
	case "client_secret_basic", "client_secret_post":
		if subtle.ConstantTimeCompare([]byte(client.Secret), []byte(secret)) != 1 {
			return invalidClient("invalid secret provided")
		}
	case "client_secret_jwt":
		return r.checkAssertion(assertion, symmetricAlgorithms, jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: []byte(client.Secret)}}})
	case "private_key_jwt":
		set, err := r.documents.keysOf(r.r.Context(), client)
		if err != nil {
			return err
		}
		return r.checkAssertion(assertion, asymmetricAlgorithms, set)
	}
	return nil
}

func basic(header string) (id, secret string, err error) {
	bad := invalidRequest("invalid authorization header value format")
	parts := strings.Fields(header)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "basic") {
		return "", "", bad
	}
	raw, err := base64.StdEncoding.DecodeString(parts[1])
	if err != nil {
		if raw, err = base64.RawStdEncoding.DecodeString(parts[1]); err != nil {
			return "", "", bad
		}
	}
	first, second, ok := strings.Cut(string(raw), ":")
	if !ok {
		return "", "", bad
	}
	for _, it := range []struct {
		from string
		to   *string
	}{{first, &id}, {second, &secret}} {
		value, err := url.QueryUnescape(it.from)
		if err != nil || invalidSecretCharacter.MatchString(value) {
			return "", "", invalidRequest("client_id and client_secret in the authorization header are not properly encoded")
		}
		*it.to = value
	}
	return id, secret, nil
}

type assertionClaims struct {
	Issuer   string          `json:"iss"`
	Subject  string          `json:"sub"`
	Audience json.RawMessage `json:"aud"`
	ID       string          `json:"jti"`
	Expires  float64         `json:"exp"`
	NotYet   float64         `json:"nbf"`
	IssuedAt float64         `json:"iat"`
}

func unverified(token string) (claims assertionClaims, err error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return claims, invalidRequest("not a JWT")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return claims, err
	}
	return claims, json.Unmarshal(raw, &claims)
}

// checkAssertion verifies the JWT that a client signed to prove its identity.
func (r *request) checkAssertion(assertion string, algorithms []jose.SignatureAlgorithm, set jose.JSONWebKeySet) error {
	if r.client.AuthAlg != "" {
		algorithms = []jose.SignatureAlgorithm{jose.SignatureAlgorithm(r.client.AuthAlg)}
	}
	parsed, err := jose.ParseSignedCompact(assertion, algorithms)
	if err != nil {
		return invalidClient("alg mismatch")
	}
	claims, err := unverified(assertion)
	if err != nil {
		return invalidClient(err.Error())
	}
	switch {
	case claims.Expires == 0:
		return invalidClient("expiration must be specified in the client_assertion JWT")
	case claims.ID == "":
		return invalidClient("unique jti (JWT ID) must be provided in the client_assertion JWT")
	case claims.Issuer != r.client.ID:
		return invalidClient("iss (JWT issuer) must be the client_id")
	}
	audiences := map[string]bool{r.issuer(): true, r.base + "/token": true, r.base + r.path(): true}
	for _, rules := range r.rules.Issuers() {
		audiences[rules.Issuer] = true
	}
	var one string
	var many []string
	if json.Unmarshal(claims.Audience, &one) == nil {
		many = []string{one}
	} else if json.Unmarshal(claims.Audience, &many) != nil {
		return invalidClient("aud (JWT audience) must be provided in the client_assertion JWT")
	}
	if !slices.ContainsFunc(many, func(it string) bool { return audiences[it] }) {
		return invalidClient("audience (aud) must equal the endpoint url, issuer identifier or token endpoint url")
	}
	seconds := float64(time.Now().Unix())
	tolerance := clockTolerance.Seconds()
	if claims.Expires <= seconds-tolerance || claims.NotYet > seconds+tolerance || claims.IssuedAt > seconds+tolerance {
		return invalidClient("the client_assertion JWT is not valid now")
	}
	candidates := set.Keys
	if id := parsed.Signatures[0].Protected.KeyID; id != "" && len(set.Key(id)) > 0 {
		candidates = set.Key(id)
	}
	for _, key := range candidates {
		if _, err := parsed.Verify(key.Key); err == nil {
			return nil
		}
	}
	return invalidClient("no key of the client matches the signature")
}
