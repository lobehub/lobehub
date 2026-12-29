// Package business holds the Business Slots: what a deployment may replace.
// The open-source program passes Default to server.Run; LobeHub Cloud passes
// its own values.
package business

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"time"

	"github.com/lobehub/lobehub/go/access"
	"github.com/lobehub/lobehub/go/oidc/clients"
	"github.com/lobehub/lobehub/go/oidc/keys"
	"github.com/lobehub/lobehub/go/oidc/store"
)

// Deployment is the configuration that a slot may need.
type Deployment struct {
	// AppURL is where users open LobeHub.
	AppURL *url.URL
	// PublicURL is the service's own domain. Nil when it has none.
	PublicURL *url.URL
	// Keys sign logins and internal tokens.
	Keys *keys.Set
}

// Slots are the parts that a deployment decides. Every one must be set, except
// where it says otherwise.
type Slots struct {
	// Rules creates the policy that chooses the issuer and the keys of a login.
	Rules func(Deployment) (RulePolicy, error)
	// Clients are built in besides LobeHub's own ones.
	Clients func() []clients.Client
	// Resources are targets of access tokens besides LobeHub's API, by the value
	// of the "resource" parameter.
	Resources func() map[string]Resource
	// Documents decides which clients may be identified by the URL of their
	// metadata (OAuth Client ID Metadata Documents).
	Documents func() Documents
	// TokenTypes changes the registered types of internal tokens, by name.
	TokenTypes func(Deployment, map[string]TokenType) error
	// Routes adds addresses to the two ports.
	Routes func(Deployment, Mounts) error
	// Access says who may call what Routes adds to Internal and Forwarded. The
	// service does not start when something has no line, a line stands for nothing,
	// or a line replaces one of its own.
	Access func() access.Table
	// Usage receives what is counted to retire old rules. It must not block.
	Usage func(context.Context, Usage)
	// Pages returns where people sign in and approve, when that is another domain
	// than AppURL. LobeHub has to serve its pages there with the same sign-in. It
	// may be nil.
	Pages func(Deployment) *url.URL `slot:"optional"`
}

// Mounts are the ports of the service.
type Mounts struct {
	// Public answers requests on the service's own domain.
	Public *http.ServeMux
	// Forwarded answers public requests that the main service passes on. Each
	// pattern needs the same line in Access.
	Forwarded Mux
	// Internal answers calls of LobeHub's own services, which have presented a
	// credential.
	Internal Mux
}

// Mux is the part of http.ServeMux that adds an address.
type Mux interface {
	Handle(pattern string, handler http.Handler)
	HandleFunc(pattern string, handler func(http.ResponseWriter, *http.Request))
}

// Entry says how a request reached the service.
type Entry struct {
	// Forwarded is true when the main service passed the request on, false on
	// the service's own domain. The port decides, never a header.
	Forwarded bool
	// Host is the domain the client used.
	Host string
}

// Rules are what a login is issued with.
type Rules struct {
	Issuer string
	Keys   *keys.Set
}

// RulePolicy chooses the rules. The issuer is stored on the grant.
type RulePolicy interface {
	// ForNewGrant decides for a new authorization, and with a nil client what
	// the metadata of the entry says.
	ForNewGrant(ctx context.Context, entry Entry, client *clients.Client) (Rules, error)
	// MayContinue tells whether a new authorization may use a grant that the
	// browser remembers. If not, what the user allowed moves on to a new grant.
	MayContinue(ctx context.Context, entry Entry, grant *store.Grant) (bool, error)
	// ForRefresh decides for a grant that exists.
	ForRefresh(ctx context.Context, grant *store.Grant) (Rules, error)
	// Issuers returns every issuer whose logins are still accepted.
	Issuers() []Rules
}

// Resource is a target of access tokens.
type Resource struct {
	// Audience is the "aud" claim, usually the address of the resource.
	Audience string
	// Scope is what a token may contain. Left out, it is what the client may ask
	// for anyway.
	Scope string
	// TTL is the lifetime of a token. The default when zero.
	TTL time.Duration
}

// Documents controls clients that are identified by a URL. Without functions
// there are none.
type Documents struct {
	// AllowFetch decides before the document is loaded.
	AllowFetch func(id string) bool
	// AllowClient decides by its content.
	AllowClient func(*clients.Client) bool
}

// Enabled tells whether a client may be identified by a URL at all.
func (d Documents) Enabled() bool { return d.AllowFetch != nil && d.AllowClient != nil }

// TokenType is a registered kind of internal token.
type TokenType struct {
	// Header is the "typ" of the token. Left out when empty, like Issuer,
	// Audience and Purpose.
	Header   string
	Issuer   string
	Audience string
	// Purpose is the "purpose" claim, which keeps kinds apart that share a key.
	Purpose string
	// Audiences lets the caller name the audience, in the claim "aud", instead
	// of Audience. It decides which ones are allowed.
	Audiences func(string) bool
	// Fixed are other claims that every token of the type has.
	Fixed map[string]any
	// ID gives every token a "jti".
	ID bool
	// Subject tells that a token acts for somebody. Without it, it has no "sub".
	Subject bool
	// Required and Optional are the claims a caller may set. Others are refused.
	Required []string
	Optional []string
	// Check refuses claims that contradict each other. It may be nil.
	Check  func(subject string, claims map[string]any) error
	TTL    time.Duration
	MaxTTL time.Duration
	// Callers may ask for the type. They are the names of the credentials.
	Callers []string
	// Keys sign the tokens. Keys other than Deployment.Keys need the issuer
	// tokens.InternalIssuer and a Purpose: services trust them for nothing else.
	Keys *keys.Set
	// Next is the same type with stricter rules, such as a key of its own and an
	// issuer. New tokens follow it while UseNext says so. Tokens of both are
	// accepted all the time, so a deployment can move a type and take that back.
	// It may be nil.
	Next    *TokenType
	UseNext func() bool
}

// Usage is something that a stricter rule would affect.
type Usage struct {
	// Kind is what was counted: "login" for a new one, "refresh" for a renewed
	// one, "internal-token" for an issued internal token, or "token-check" for
	// tokens that a service has accepted.
	Kind string
	// TokenType is the kind of internal token.
	TokenType string
	ClientID  string
	Issuer    string
	// Host is the domain of a login or a renewal.
	Host string
	// Verifier is the code that accepted a token.
	Verifier string
	Audience string
	Purpose  string
	// Problem says which stricter check would refuse the token. Empty when none
	// would.
	Problem string
	Count   int64
}

// Default returns the slots of the open-source program.
func Default() Slots {
	return Slots{
		Rules:      oneIssuer,
		Clients:    func() []clients.Client { return nil },
		Resources:  func() map[string]Resource { return nil },
		Documents:  func() Documents { return Documents{} },
		TokenTypes: func(Deployment, map[string]TokenType) error { return nil },
		Routes:     func(Deployment, Mounts) error { return nil },
		Access:     func() access.Table { return nil },
		Usage:      func(context.Context, Usage) {},
	}
}

// Validate reports the slots that a deployment forgot.
func (s Slots) Validate() error {
	v := reflect.ValueOf(s)
	for i := range v.NumField() {
		if v.Field(i).IsNil() && v.Type().Field(i).Tag.Get("slot") != "optional" {
			return fmt.Errorf("business slot %s is not set", v.Type().Field(i).Name)
		}
	}
	return nil
}

// singleIssuer signs everything with one key set. A grant keeps the issuer it
// was created with, so the address of a deployment can change without signing
// anyone out.
type singleIssuer struct {
	// app belongs to logins that the main server passes on, and to grants from
	// before the issuer was recorded.
	app string
	// direct belongs to logins on the service's own domain. Empty without one.
	direct string
	keys   *keys.Set
}

func oneIssuer(d Deployment) (RulePolicy, error) {
	out := singleIssuer{app: clients.Origin(d.AppURL) + "/oidc", keys: d.Keys}
	if d.PublicURL != nil {
		out.direct = clients.Origin(d.PublicURL)
	}
	return out, nil
}

func (p singleIssuer) ForNewGrant(_ context.Context, entry Entry, _ *clients.Client) (Rules, error) {
	if !entry.Forwarded {
		return Rules{Issuer: p.direct, Keys: p.keys}, nil
	}
	return Rules{Issuer: p.app, Keys: p.keys}, nil
}

// MayContinue keeps logins of the two domains apart, because the client knows
// the issuer of the one that it asked. A grant that names yet another issuer is
// used further, as in Node.
func (p singleIssuer) MayContinue(_ context.Context, entry Entry, grant *store.Grant) (bool, error) {
	direct := p.direct != "" && grant.Issuer == p.direct
	return entry.Forwarded != direct, nil
}

func (p singleIssuer) ForRefresh(_ context.Context, grant *store.Grant) (Rules, error) {
	if grant.Issuer == "" {
		return Rules{Issuer: p.app, Keys: p.keys}, nil
	}
	return Rules{Issuer: grant.Issuer, Keys: p.keys}, nil
}

func (p singleIssuer) Issuers() []Rules {
	out := []Rules{{Issuer: p.app, Keys: p.keys}}
	if p.direct != "" {
		out = append(out, Rules{Issuer: p.direct, Keys: p.keys})
	}
	return out
}
