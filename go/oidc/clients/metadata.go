package clients

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// Metadata is what an application says about itself (RFC 7591): decoded JSON,
// with every mistake that an outsider can make.
type Metadata map[string]any

// MetadataError is a mistake in the metadata, in words for its author.
type MetadataError string

func (e MetadataError) Error() string { return string(e) }

// Limits are what the service supports.
type Limits struct {
	Scopes     []string
	GrantTypes []string
	// Document is set for metadata from the application's own address. Its author
	// cannot know this service, so values that it does not support are skipped.
	Document bool
}

// AuthMethods are the ways to authenticate a client, in the order in which
// messages list them.
var (
	AuthMethods   = []string{"client_secret_basic", "client_secret_jwt", "client_secret_post", "private_key_jwt", "none"}
	ResponseTypes = []string{"code id_token", "code", "id_token", "none"}
)

var (
	loopbacks        = []string{"localhost", "127.0.0.1", "[::1]"}
	forbiddenSchemes = []string{"javascript", "vbscript", "data", "blob", "file", "about"}
	emailPattern     = regexp.MustCompile("^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)*$")
	unprintable      = regexp.MustCompile(`[^\x20-\x7E]`)
	schemePattern    = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9+.-]*:`)
)

// The kinds of values, each in the order in which they are checked.
var (
	booleanFields = []string{"backchannel_logout_session_required", "dpop_bound_access_tokens", "require_auth_time", "require_pushed_authorization_requests"}
	listFields    = []string{"contacts", "default_acr_values", "grant_types", "post_logout_redirect_uris", "redirect_uris", "response_types", "response_modes"}
	textFields    = []string{
		"application_type", "backchannel_logout_uri", "client_id", "client_name", "client_secret", "client_uri",
		"id_token_signed_response_alg", "initiate_login_uri", "jwks_uri", "logo_uri", "policy_uri", "scope",
		"sector_identifier_uri", "subject_type", "token_endpoint_auth_method", "tos_uri",
	}
	// AddressFields lead to pages and files of the client.
	AddressFields = []string{
		"backchannel_logout_uri", "client_uri", "initiate_login_uri", "jwks_uri", "logo_uri", "policy_uri",
		"sector_identifier_uri", "tos_uri",
	}
	secureFields = []string{"initiate_login_uri", "sector_identifier_uri"}
	numberFields = []string{"default_max_age", "client_secret_expires_at"}
	otherFields  = []string{"client_id_issued_at", "jwks", "token_endpoint_auth_signing_alg"}
)

func defaults() Metadata {
	return Metadata{
		"application_type":                      "web",
		"backchannel_logout_session_required":   false,
		"dpop_bound_access_tokens":              false,
		"grant_types":                           []any{GrantAuthorizationCode},
		"id_token_signed_response_alg":          "RS256",
		"post_logout_redirect_uris":             []any{},
		"require_auth_time":                     false,
		"require_pushed_authorization_requests": false,
		"response_types":                        []any{"code"},
		"subject_type":                          "public",
		"token_endpoint_auth_method":            "client_secret_basic",
	}
}

// Parse checks metadata. It returns the client and the metadata as it counts,
// with defaults and without what the service does not know. The error is a
// MetadataError.
func Parse(given Metadata, limits Limits) (*Client, Metadata, error) {
	m := defaults()
	if limits.Document {
		m["token_endpoint_auth_method"] = "none"
	}
	for _, name := range slices.Concat(booleanFields, listFields, textFields, numberFields, otherFields) {
		if value, ok := given[name]; ok {
			m[name] = value
		}
	}
	if methods, ok := given["token_endpoint_auth_methods_supported"]; ok && limits.Document {
		method, err := chooseMethod(given["token_endpoint_auth_method"], methods)
		if err != nil {
			return nil, nil, err
		}
		m["token_endpoint_auth_method"] = method
	}
	for _, check := range []func(Limits) error{
		m.checkRequired, m.checkKinds, m.checkValues, m.checkAddresses, m.checkScope,
		m.checkRedirects, m.checkContacts, m.settleGrants,
	} {
		if err := check(limits); err != nil {
			return nil, nil, err
		}
	}
	data, err := json.Marshal(m)
	if err != nil {
		return nil, nil, err
	}
	client := &Client{Document: limits.Document}
	if err := json.Unmarshal(data, client); err != nil {
		return nil, nil, MetadataError("metadata has a value of the wrong type")
	}
	return client, m, nil
}

func wrong(format string, args ...any) error { return MetadataError(fmt.Sprintf(format, args...)) }

func (m Metadata) text(name string) string {
	value, _ := m[name].(string)
	return value
}

func (m Metadata) list(name string) []string {
	var out []string
	values, _ := m[name].([]any)
	for _, value := range values {
		if text, ok := value.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

func (m Metadata) setList(name string, values []string) {
	out := make([]any, len(values))
	for i, value := range values {
		out[i] = value
	}
	m[name] = out
}

// NeedsSecret tells whether the client proves its identity with a secret.
func (m Metadata) NeedsSecret() bool {
	switch m["token_endpoint_auth_method"] {
	case "private_key_jwt", "none", "tls_client_auth", "self_signed_tls_client_auth",
		"attest_jwt_client_auth", "attest_jwt_client_auth_dpop":
	default:
		return true
	}
	return strings.HasPrefix(m.text("id_token_signed_response_alg"), "HS") ||
		strings.HasPrefix(m.text("token_endpoint_auth_signing_alg"), "HS")
}

func (m Metadata) checkRequired(Limits) error {
	required := []string{"client_id"}
	if m.NeedsSecret() {
		required = append(required, "client_secret")
	}
	if types, ok := m["response_types"].([]any); ok && len(types) > 0 {
		required = append(required, "redirect_uris")
	} else if _, ok := m["redirect_uris"]; !ok {
		m["redirect_uris"] = []any{}
	}
	for _, name := range required {
		if value := m[name]; value == nil || value == "" {
			return wrong("%s is mandatory property", name)
		}
	}
	if m["token_endpoint_auth_method"] == "private_key_jwt" && m["jwks"] == nil && m["jwks_uri"] == nil {
		return wrong("jwks or jwks_uri is mandatory for this client")
	}
	return nil
}

func (m Metadata) checkKinds(Limits) error {
	for _, name := range booleanFields {
		if value, ok := m[name]; ok {
			if _, ok := value.(bool); !ok {
				return wrong("%s must be a boolean", name)
			}
		}
	}
	for _, name := range listFields {
		if value, ok := m[name]; ok {
			if _, ok := value.([]any); !ok {
				return wrong("%s must be an array", name)
			}
		}
	}
	for _, name := range textFields {
		if value, ok := m[name]; ok {
			if text, ok := value.(string); !ok || text == "" {
				return wrong("%s must be a non-empty string if provided", name)
			}
		}
	}
	for _, name := range listFields {
		values, ok := m[name].([]any)
		if !ok {
			continue
		}
		var kept []string
		for _, value := range values {
			text, ok := value.(string)
			if !ok || text == "" {
				return wrong("%s must only contain strings", name)
			}
			if !slices.Contains(kept, text) {
				kept = append(kept, text)
			}
		}
		m.setList(name, kept)
	}
	for _, name := range []string{"client_id", "client_secret"} {
		if unprintable.MatchString(m.text(name)) {
			return wrong("invalid %s value", name)
		}
	}
	return nil
}

func (m Metadata) checkValues(limits Limits) error {
	types := m.list("response_types")
	for i, it := range types {
		words := strings.Split(it, " ")
		slices.Sort(words)
		types[i] = strings.Join(slices.Compact(words), " ")
	}
	m.setList("response_types", types)

	signing := []string{}
	switch m["token_endpoint_auth_method"] {
	case "private_key_jwt":
		signing = []string{"RS256", "PS256", "ES256", "EdDSA"}
	case "client_secret_jwt":
		signing = []string{"HS256"}
	}
	for _, field := range []struct {
		name    string
		allowed []string
	}{
		{"application_type", []string{"native", "web"}},
		{"default_acr_values", nil},
		{"grant_types", limits.GrantTypes},
		{"id_token_signed_response_alg", []string{"RS256"}},
		{"response_types", ResponseTypes},
		{"response_modes", []string{"query", "fragment", "form_post"}},
		{"subject_type", []string{"public"}},
		{"token_endpoint_auth_method", AuthMethods},
		{"token_endpoint_auth_signing_alg", signing},
	} {
		if err := m.checkValue(field.name, field.allowed, limits.Document); err != nil {
			return err
		}
	}
	return nil
}

func (m Metadata) checkValue(name string, allowed []string, skip bool) error {
	value, ok := m[name]
	if !ok {
		return nil
	}
	if !slices.Contains(listFields, name) {
		if text, _ := value.(string); slices.Contains(allowed, text) {
			return nil
		}
		if len(allowed) == 0 {
			return wrong("%s must not be provided (no values are allowed)", name)
		}
		return wrong("%s must be %s", name, either(allowed))
	}
	values := m.list(name)
	kept := slices.DeleteFunc(slices.Clone(values), func(it string) bool { return !slices.Contains(allowed, it) })
	switch {
	case skip && (len(allowed) > 0 && len(kept) < len(values) || name == "grant_types" || name == "response_types"):
		if len(kept) == 0 {
			return wrong("%s has no values supported by this authorization server", name)
		}
		m.setList(name, kept)
	case len(kept) == len(values):
	case len(allowed) == 0:
		return wrong("%s must be empty (no values are allowed)", name)
	default:
		return wrong("%s can only contain %s", name, either(allowed))
	}
	return nil
}

// either formats names like "a", "a or b" and "a, b, or c".
func either(names []string) string {
	quoted := make([]string, len(names))
	for i, name := range names {
		quoted[i] = "'" + name + "'"
	}
	last := len(quoted) - 1
	switch len(quoted) {
	case 1:
		return quoted[0]
	case 2:
		return quoted[0] + " or " + quoted[1]
	}
	return strings.Join(quoted[:last], ", ") + ", or " + quoted[last]
}

func (m Metadata) checkAddresses(Limits) error {
	for _, name := range AddressFields {
		if _, ok := m[name]; !ok {
			continue
		}
		scheme := ""
		if u := ParseURL(m.text(name)); u != nil {
			scheme = u.Scheme
		}
		if slices.Contains(secureFields, name) {
			if scheme != "https" {
				return wrong("%s must be a https uri", name)
			}
		} else if scheme != "https" && scheme != "http" {
			return wrong("%s must be a web uri", name)
		}
	}
	return nil
}

// ParseURL parses an absolute URL as browsers do in the cases that matter here.
// It returns nil for anything else.
func ParseURL(value string) *url.URL {
	value = strings.TrimFunc(value, func(c rune) bool { return c <= ' ' })
	if !schemePattern.MatchString(value) {
		return nil
	}
	u, err := url.Parse(value)
	if err != nil {
		return nil
	}
	u.Host = strings.ToLower(u.Host)
	if (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() == "" {
		return nil
	}
	return u
}

func (m Metadata) checkScope(limits Limits) error {
	var kept []string
	for scope := range strings.SplitSeq(m.text("scope"), " ") {
		if m.text("scope") == "" {
			return nil
		}
		if !slices.Contains(limits.Scopes, scope) {
			return wrong("scope must only contain Authorization Server supported scope values")
		}
		if !slices.Contains(kept, scope) {
			kept = append(kept, scope)
		}
	}
	m["scope"] = strings.Join(kept, " ")
	return nil
}

func (m Metadata) checkRedirects(Limits) error {
	for _, name := range []string{"post_logout_redirect_uris", "redirect_uris"} {
		for _, uri := range m.list(name) {
			if err := m.checkRedirect(name, uri); err != nil {
				return err
			}
		}
	}
	return nil
}

func (m Metadata) checkRedirect(name, uri string) error {
	u := ParseURL(uri)
	if u == nil {
		return wrong("%s must only contain valid uris", name)
	}
	if strings.Contains(uri, "#") {
		return wrong("%s must not contain fragments", name)
	}
	host := hostOf(u)
	if m["application_type"] == "web" {
		if u.Scheme != "https" && u.Scheme != "http" {
			return wrong("%s must only contain web uris", name)
		}
		if slices.Contains(m.list("grant_types"), "implicit") {
			if u.Scheme == "http" {
				return wrong("%s for web clients using implicit flow MUST only register URLs using the https scheme", name)
			}
			if host == "localhost" {
				return wrong("%s for web clients using implicit flow must not be using localhost", name)
			}
		}
		return nil
	}
	switch {
	case u.Scheme == "http" && !slices.Contains(loopbacks, host):
		return wrong("%s for native clients using http as a protocol can only use loopback addresses as hostnames", name)
	case u.Scheme == "https" && slices.Contains(loopbacks, host):
		return wrong("%s for native clients using claimed HTTPS URIs must not be using %s as hostname", name, host)
	case slices.Contains(forbiddenSchemes, u.Scheme):
		return wrong("%s must not use the %s URI scheme", name, u.Scheme)
	}
	return nil
}

// hostOf returns the host without its port. An IPv6 address keeps its brackets.
func hostOf(u *url.URL) string {
	if host := u.Hostname(); !strings.Contains(host, ":") {
		return host
	}
	return "[" + u.Hostname() + "]"
}

// RedirectIssue tells why a user or a registered app may not use a redirect
// URI, or "". The settings page shows a message for each reason.
func RedirectIssue(uri string) string {
	uri = strings.TrimSpace(uri)
	if strings.Contains(uri, "*") {
		return "wildcard"
	}
	u := ParseURL(uri)
	switch {
	case u == nil:
		return "malformed"
	case u.Scheme != "https" && (u.Scheme != "http" || !slices.Contains(loopbacks, hostOf(u))):
		return "insecure"
	case u.Fragment != "":
		return "fragment"
	case u.User != nil && u.User.String() != "":
		return "credentials"
	}
	return ""
}

func (m Metadata) checkContacts(Limits) error {
	for _, contact := range m.list("contacts") {
		if !emailPattern.MatchString(contact) {
			return wrong("contacts can only contain email addresses")
		}
	}
	for _, name := range numberFields {
		if value, ok := m[name]; ok {
			if number, ok := value.(float64); !ok || number < 0 || number != math.Trunc(number) || number > 1<<53-1 {
				return wrong("%s must be a non-negative integer", name)
			}
		}
	}
	return nil
}

// settleGrants makes the grant types agree with the response types.
func (m Metadata) settleGrants(Limits) error {
	types, grants := m.list("response_types"), m.list("grant_types")
	if len(types) > 0 && len(m.list("redirect_uris")) == 0 {
		return wrong("redirect_uris must contain members")
	}
	if modes, ok := m["response_modes"]; ok && len(types) > 0 && len(modes.([]any)) == 0 {
		return wrong("response_modes must contain members")
	}
	agree := func(grant string, used bool) {
		if has := slices.Contains(grants, grant); used && !has {
			grants = append(grants, grant)
		} else if !used && has {
			grants = slices.DeleteFunc(grants, func(it string) bool { return it == grant })
		}
	}
	words := strings.Fields(strings.Join(types, " "))
	agree(GrantAuthorizationCode, slices.Contains(words, "code"))
	agree("implicit", slices.Contains(words, "id_token"))
	m.setList("grant_types", grants)
	if m["jwks"] != nil && m["jwks_uri"] != nil {
		return wrong("jwks and jwks_uri must not be used at the same time")
	}
	return nil
}

// chooseMethod picks how the client of a document authenticates, from the ways
// it supports. Its own keys are the best one.
func chooseMethod(preferred, supported any) (string, error) {
	const name = "token_endpoint_auth_methods_supported"
	values, ok := supported.([]any)
	if !ok {
		return "", wrong("%s must be an array", name)
	}
	var methods []string
	for _, value := range values {
		text, ok := value.(string)
		if !ok || text == "" {
			return "", wrong("%s must only contain strings", name)
		}
		methods = append(methods, text)
	}
	first, given := preferred.(string)
	if given && !slices.Contains(methods, first) {
		return "", wrong("%s must include the value of provided token_endpoint_auth_method", name)
	}
	options := methods
	if given {
		options = append([]string{first}, options...)
	}
	if slices.Contains(methods, "private_key_jwt") {
		return "private_key_jwt", nil
	}
	for _, option := range options {
		if slices.Contains(AuthMethods, option) {
			return option, nil
		}
	}
	return "", wrong("%s includes no supported values", name)
}
