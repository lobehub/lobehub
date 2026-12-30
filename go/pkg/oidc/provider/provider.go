// Package provider implements the OAuth 2.0 and OpenID Connect endpoints.
//
// LobeHub had them in Node, with the oidc-provider library, and still can: a
// deployment switches between the two at any time. So this package keeps the
// behaviour of version 9.16 of that library for every request that LobeHub's
// clients send, reads and writes the same rows, and is compared with it by
// tests (see apps/server/src/services/oidc/__tests__/parity).
package provider

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/url"
	"time"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// Lifetimes.
const (
	accessTokenTTL     = 7 * 24 * time.Hour
	userClientTokenTTL = time.Hour // apps that users created
	shortTTL           = 10 * time.Minute
	grantTTL           = 100 * 365 * 24 * time.Hour
	idTokenTTL         = time.Hour
	interactionTTL     = time.Hour
	refreshTokenTTL    = 30 * 24 * time.Hour
	sessionTTL         = 30 * 24 * time.Hour
)

// Account is a user of LobeHub.
type Account struct {
	ID string
	// Nil when the user has none.
	Name, Picture, Email *string
	EmailVerified        bool
}

// Host is the main service. An error means that the answer is not known.
type Host interface {
	// Account returns nil for a user that does not exist or is banned.
	Account(ctx context.Context, id string) (*Account, error)
	// AuthorizeResource returns the reason when the client may not ask for the
	// resource.
	AuthorizeResource(ctx context.Context, client, resource string) (allowed bool, reason string, err error)
	// ClientAccess tells whether the user may still use the client.
	ClientAccess(ctx context.Context, client, account string) (bool, error)
}

// Flags turn on optional features.
type Flags struct {
	APIScopes            bool
	ClientCredentials    bool
	Registration         bool
	RegistrationApproval bool
}

type Config struct {
	Deployment business.Deployment
	// MarketURL is where the marketplace client returns to.
	MarketURL *url.URL
	Cookies   keys.Keygrip
	Vault     *keys.Vault
	Flags     Flags
}

type Provider struct {
	config    Config
	store     *store.Store
	host      Host
	slots     business.Slots
	rules     business.RulePolicy
	builtin   map[string]*clients.Client
	resources map[string]business.Resource
	documents *documents
	scopes    []string
}

func New(config Config, state *store.Store, host Host, slots business.Slots) (*Provider, error) {
	rules, err := slots.Rules(config.Deployment)
	if err != nil {
		return nil, err
	}
	p := &Provider{
		config:    config,
		store:     state,
		host:      host,
		slots:     slots,
		rules:     rules,
		builtin:   map[string]*clients.Client{},
		resources: resources(config, slots.Resources()),
		scopes:    supportedScopes(config.Flags),
	}
	p.documents = newDocuments(slots.Documents(), p.limits())
	for _, client := range append(builtinClients(config), slots.Clients()...) {
		if p.builtin[client.ID] != nil {
			return nil, errors.New("client " + client.ID + " is registered more than once")
		}
		client.BuiltIn = true
		p.builtin[client.ID] = &client
	}
	return p, nil
}

// Issuers returns every issuer whose logins are still accepted.
func (p *Provider) Issuers() []business.Rules { return p.rules.Issuers() }

// Audiences returns the values of "aud" in access tokens. Those that name one
// acceptance or site are without its id.
func (p *Provider) Audiences() []string {
	out := []string{APIAudience, extensionResource, "urn:lobehub:acceptance", "urn:lobehub:site"}
	for _, it := range p.resources {
		out = append(out, it.Audience)
	}
	return out
}

// Client returns a client that may be used, or nil.
func (p *Provider) Client(ctx context.Context, id string) (*clients.Client, error) {
	if client := p.builtin[id]; client != nil {
		return client, nil
	}
	if p.documents.enabled() && isDocumentID(id) {
		return p.documents.client(ctx, id)
	}
	row, err := p.store.Client(ctx, id)
	if err != nil || row == nil {
		return nil, err
	}
	return p.registered(row)
}

// newID returns a random id in the form that Node uses.
func newID() string { return random(32) }

func random(size int) string {
	raw := make([]byte, size)
	_, _ = rand.Read(raw) // never fails
	return base64.RawURLEncoding.EncodeToString(raw)
}

// randomBelow returns numbers from 0 to limit-1, each one as likely as the others.
func randomBelow(limit, count int) []int {
	out := make([]int, 0, count)
	raw := make([]byte, 2*count)
	for {
		_, _ = rand.Read(raw)
		for _, it := range raw {
			if int(it) >= 256/limit*limit {
				continue
			}
			if out = append(out, int(it)%limit); len(out) == count {
				return out
			}
		}
	}
}

func randomHex(size int) string {
	raw := make([]byte, size)
	_, _ = rand.Read(raw)
	return hex.EncodeToString(raw)
}

func now() int64 { return time.Now().Unix() }

func meta(kind, id string, ttl time.Duration) store.Meta {
	issued := now()
	return store.Meta{ID: id, Kind: kind, IssuedAt: issued, Expires: issued + int64(ttl/time.Second)}
}

func pointer[T any](value T) *T { return &value }
