package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf16"

	"github.com/go-jose/go-jose/v4"
	"golang.org/x/sync/singleflight"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
)

const (
	documentTimeout = 2500 * time.Millisecond
	documentLimit   = 5 << 10
	keySetLimit     = 256 << 10
	documentMinAge  = 30 * time.Second
	documentMaxAge  = 24 * time.Hour
	keySetMinAge    = time.Minute
	cachedDocuments = 100
	// documentIDLimit is what the database can keep.
	documentIDLimit = 255
)

// invisibleLetters are letters and marks that show nothing.
const invisibleLetters = "\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0"

// documentGrants are the grant types of a client with a document. Whoever has a
// website can have one, and every other way to a token leaves out the redirect
// to an address of the client, so a stranger could use its name.
var documentGrants = []string{clients.GrantAuthorizationCode, clients.GrantRefreshToken}

// documents loads clients that are identified by the URL of their metadata
// (OAuth Client ID Metadata Document), and their keys. Nobody has registered
// them here, so they get less than a registered client: see limit,
// mayUse and consentPrompt. src/libs/oidc-provider/urlClients.ts has the same
// rules.
type documents struct {
	rules  business.Documents
	http   *http.Client
	limits clients.Limits

	loading singleflight.Group
	mu      sync.Mutex
	loaded  map[string]loadedDocument
	keys    map[string]loadedKeys
}

type loadedDocument struct {
	client *clients.Client
	until  time.Time
}

type loadedKeys struct {
	set   jose.JSONWebKeySet
	until time.Time
}

func newDocuments(rules business.Documents, limits clients.Limits) *documents {
	limits.Document = true
	return &documents{
		rules: rules, limits: limits,
		http:   &http.Client{Transport: publicTransport(), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		loaded: map[string]loadedDocument{}, keys: map[string]loadedKeys{},
	}
}

func (d *documents) enabled() bool { return d.rules.Enabled() }

var dotSegment = regexp.MustCompile(`(?i)(?:^|/)(?:\.|%2e){1,2}(?:/|$)`)

// isDocumentID tells whether a client id has the form that the specification
// asks for: https, with a path that means the same to everyone, and nothing
// that could make two different ids look alike.
func isDocumentID(id string) bool {
	if len(id) < 8 || !strings.EqualFold(id[:8], "https://") ||
		strings.ContainsFunc(id, func(c rune) bool { return c <= ' ' || c == '\\' || c == 0x7f || c == '#' }) {
		return false
	}
	u := clients.ParseURL(id)
	if u == nil || u.User != nil {
		return false
	}
	path, _, _ := strings.Cut(id[8:], "?")
	slash := strings.IndexByte(path, '/')
	return slash > 0 && path[slash:] != "/" && !dotSegment.MatchString(path[slash:])
}

func refusedDocument(description, detail string) *Error {
	return &Error{Status: http.StatusBadRequest, Code: "invalid_client", Description: description, Detail: detail, NoRedirect: true}
}

const documentFailed = "client_id metadata document fetch failed"

// client returns the client of a document. A document that cannot be used is
// always the client's fault, so the error is an answer.
func (d *documents) client(ctx context.Context, id string) (*clients.Client, error) {
	client := d.cached(id)
	if client == nil {
		if len(id) > documentIDLimit || !d.rules.AllowFetch(id) {
			return nil, refusedDocument("client_id metadata document fetch not allowed", "")
		}
		// Whoever waits for it as well should not lose it when this request ends.
		ctx := context.WithoutCancel(ctx)
		found, err, _ := d.loading.Do(id, func() (any, error) { return d.load(ctx, id) })
		if err != nil {
			return nil, err
		}
		client = found.(*clients.Client)
	}
	if !d.rules.AllowClient(client) {
		return nil, refusedDocument("client is not allowed", "")
	}
	return client, nil
}

func (d *documents) cached(id string) *clients.Client {
	d.mu.Lock()
	defer d.mu.Unlock()
	if it, ok := d.loaded[id]; ok && time.Now().Before(it.until) {
		return it.client
	}
	return nil
}

func (d *documents) load(ctx context.Context, id string) (*clients.Client, error) {
	data, header, err := d.fetch(ctx, id, documentLimit)
	if err != nil {
		return nil, refusedDocument(documentFailed, err.Error())
	}
	var parsed any
	if err := json.Unmarshal(data, &parsed); err != nil {
		return nil, refusedDocument(documentFailed, err.Error())
	}
	given, ok := parsed.(map[string]any)
	if !ok {
		return nil, refusedDocument("client_id metadata document is not a JSON object", "")
	}
	if err := checkDocument(id, given); err != nil {
		return nil, err
	}
	client, _, err := clients.Parse(given, d.limits)
	if err != nil {
		return nil, refusedDocument(err.Error(), "")
	}
	if err := d.limit(client); err != nil {
		return nil, err
	}

	age := min(max(maxAge(header), documentMinAge), documentMaxAge)
	d.mu.Lock()
	defer d.mu.Unlock()
	remember(d.loaded, id, loadedDocument{client, time.Now().Add(age)}, func(it loadedDocument) time.Time { return it.until })
	return client, nil
}

// remember keeps a value, and drops the one that ends first when there are too
// many.
func remember[T any](known map[string]T, id string, value T, until func(T) time.Time) {
	known[id] = value
	if len(known) <= cachedDocuments {
		return
	}
	first := ""
	for key, it := range known {
		if key != id && (first == "" || until(it).Before(until(known[first]))) {
			first = key
		}
	}
	delete(known, first)
}

// limit takes away what a stranger must not have. An answer with a token
// in it needs no proof of the client (PKCE), and the page after a sign-out could
// be anywhere, reached through a link to this service.
func (d *documents) limit(client *clients.Client) error {
	client.GrantTypes = slices.DeleteFunc(client.GrantTypes, func(it string) bool { return !slices.Contains(documentGrants, it) })
	client.ResponseTypes = slices.DeleteFunc(client.ResponseTypes, func(it string) bool { return it != "code" })
	client.PostLogoutRedirectURIs = nil
	if len(client.ResponseTypes) == 0 {
		return refusedDocument("client_id metadata document must allow the response type code", "")
	}
	own := func(address string) bool {
		u := clients.ParseURL(address)
		return u != nil && clients.Origin(u) == clients.Origin(clients.ParseURL(client.ID))
	}
	if client.JWKSURI != "" && !own(client.JWKSURI) { // a stranger would pick what this service loads
		return refusedDocument("client_id metadata document jwks_uri must be on the site of the client", "")
	}
	if !own(client.PolicyURI) && !d.rules.Knows(client.ID) {
		client.PolicyURI = ""
	}
	if client.Name != "" && !isPlainName(client.Name) {
		return refusedDocument(fmt.Sprintf("client_name must have letters or digits, at most %d characters, and no invisible ones", maxClientName), "")
	}
	return nil
}

// isPlainName refuses a name that could hide the host below it on the consent
// page: a long or an empty one, or one with line breaks or a changed direction
// of writing.
func isPlainName(name string) bool {
	visible := false
	for _, c := range name {
		if unicode.In(c, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp) || strings.ContainsRune(invisibleLetters, c) {
			return false
		}
		visible = visible || unicode.IsLetter(c) || unicode.IsNumber(c)
	}
	return visible && len(utf16.Encode([]rune(name))) <= maxClientName
}

func checkDocument(id string, given clients.Metadata) error {
	if given["client_id"] != id {
		return refusedDocument("client_id metadata document client_id does not match the expected value", "")
	}
	shared := []any{"client_secret_basic", "client_secret_post", "client_secret_jwt"}
	methods, _ := given["token_endpoint_auth_methods_supported"].([]any)
	for _, method := range append(slices.Clone(methods), given["token_endpoint_auth_method"]) {
		if slices.Contains(shared, method) {
			return refusedDocument("client_id metadata document must not use shared-secret token endpoint authentication methods", "")
		}
	}
	for _, name := range []string{"client_secret", "client_secret_expires_at"} {
		if _, ok := given[name]; ok {
			return refusedDocument("client_id metadata document must not contain client_secret or client_secret_expires_at", "")
		}
	}
	for _, name := range clients.AddressFields {
		value, ok := given[name]
		if !ok {
			continue
		}
		if u := clients.ParseURL(fmt.Sprint(value)); u == nil || u.Scheme != "https" {
			return refusedDocument(fmt.Sprintf("client_id metadata document %s must be an https: URL", name), "")
		}
	}
	return nil
}

// keysOf returns the public keys of a client that signs its requests.
func (d *documents) keysOf(ctx context.Context, client *clients.Client) (jose.JSONWebKeySet, error) {
	data := []byte(client.JWKS)
	if client.JWKSURI == "" {
		return publicKeys(data)
	}
	d.mu.Lock()
	known, ok := d.keys[client.JWKSURI]
	d.mu.Unlock()
	if ok && time.Now().Before(known.until) {
		return known.set, nil
	}
	ctx = context.WithoutCancel(ctx)
	set, err, _ := d.loading.Do("keys "+client.JWKSURI, func() (any, error) {
		data, header, err := d.fetch(ctx, client.JWKSURI, keySetLimit)
		if err != nil {
			return nil, err
		}
		set, err := publicKeys(data)
		if err != nil {
			return nil, err
		}
		until := time.Now().Add(min(max(maxAge(header), keySetMinAge), documentMaxAge))
		d.mu.Lock()
		defer d.mu.Unlock()
		remember(d.keys, client.JWKSURI, loadedKeys{set, until}, func(it loadedKeys) time.Time { return it.until })
		return set, nil
	})
	if err != nil {
		answer := invalidMetadata("client JSON Web Key Set failed to be refreshed")
		answer.Detail = err.Error()
		return jose.JSONWebKeySet{}, answer
	}
	return set.(jose.JSONWebKeySet), nil
}

// publicKeys reads the keys of a client. One that this service cannot use, such
// as a new kind of key, does not spoil the others.
func publicKeys(data []byte) (set jose.JSONWebKeySet, err error) {
	var raw struct {
		Keys []json.RawMessage `json:"keys"`
	}
	if err := json.Unmarshal(data, &raw); err != nil || raw.Keys == nil {
		return set, invalidMetadata("client JSON Web Key Set is invalid")
	}
	for _, it := range raw.Keys {
		var key jose.JSONWebKey
		if key.UnmarshalJSON(it) == nil && key.IsPublic() && key.Use != "enc" {
			set.Keys = append(set.Keys, key)
		}
	}
	return set, nil
}

func (d *documents) fetch(ctx context.Context, address string, limit int64) ([]byte, http.Header, error) {
	ctx, cancel := context.WithTimeout(ctx, documentTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, nil, err
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", "")
	response, err := d.http.Do(request)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return nil, nil, fmt.Errorf("unexpected response status %d", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(data)) > limit {
		return nil, nil, errors.New("response too large")
	}
	return data, response.Header, nil
}

var maxAgeDirective = regexp.MustCompile(`(?i)(?:^|,)\s*max-age\s*=\s*(\d+)`)

// maxAge returns how long an answer stays fresh, or 0.
func maxAge(header http.Header) time.Duration {
	if found := maxAgeDirective.FindStringSubmatch(header.Get("Cache-Control")); found != nil {
		seconds, err := strconv.ParseInt(found[1], 10, 32)
		if err != nil {
			return documentMaxAge // more than anyone keeps it
		}
		return time.Duration(seconds) * time.Second
	}
	if expires, err := http.ParseTime(header.Get("Expires")); err == nil {
		return time.Until(expires)
	}
	return 0
}

// publicTransport only connects to public addresses. The names come from
// strangers, and one could lead to a server inside our own network. The check
// is on the address that is used, after the name was resolved.
func publicTransport() http.RoundTripper {
	dialer := &net.Dialer{Control: func(_, address string, _ syscall.RawConn) error {
		target, err := netip.ParseAddrPort(address)
		if err != nil {
			return err
		}
		if !isPublic(target.Addr()) {
			return errors.New("hostname resolves to a special-use IP address")
		}
		return nil
	}}
	return &http.Transport{DialContext: dialer.DialContext, ForceAttemptHTTP2: true, IdleConnTimeout: time.Minute, MaxIdleConns: 20}
}

var specialUse = prefixes(
	"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
	"192.0.0.0/24", "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16",
	"192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4",
	"::/127", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "100:0:0:1::/64", "2001::/23", "2001:db8::/32",
	"2002::/16", "2620:4f:8000::/48", "3fff::/20", "5f00::/16", "fc00::/7", "fe80::/10",
)

func prefixes(values ...string) []netip.Prefix {
	out := make([]netip.Prefix, len(values))
	for i, value := range values {
		out[i] = netip.MustParsePrefix(value)
	}
	return out
}

func isPublic(address netip.Addr) bool {
	address = address.Unmap().WithZone("")
	return address.IsValid() && !address.IsMulticast() &&
		!slices.ContainsFunc(specialUse, func(it netip.Prefix) bool { return it.Contains(address) })
}
