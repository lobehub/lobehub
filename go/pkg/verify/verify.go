// Package verify checks tokens that the OIDC service has issued, with a copy of
// its public keys. The caller says which kind of token it expects, so a token
// for another purpose is refused even when its signature is valid.
package verify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"connectrpc.com/connect"
	"github.com/go-jose/go-jose/v4"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
)

// ErrInvalid is in every error about the token itself. Another error means that
// the keys could not be loaded, so nothing is known about the token.
var ErrInvalid = errors.New("the token is not valid")

func invalid(reason string) error { return fmt.Errorf("%w: %s", ErrInvalid, reason) }

var algorithms = []jose.SignatureAlgorithm{keys.Algorithm}

// Expect is what a token has to be.
type Expect struct {
	// Issuer, Audience and Purpose have to be exactly these. An empty one means
	// that the token must not have the claim, so a stricter kind of token never
	// passes as a weaker one.
	Issuer   string
	Audience string
	Purpose  string
	// Subject and Claims are what the token must have, besides "exp".
	Subject bool
	Claims  []string
	// Check refuses claims that contradict each other. It may be nil.
	Check func(Claims) error
	// MaxTTL is the longest time from "iat" to "exp", which the token then must
	// have both. Not checked when zero.
	MaxTTL time.Duration
	// Skew is how far "iat" may be in the future, since clocks differ. It does
	// not make a token last longer. Used with MaxTTL only.
	Skew time.Duration
}

// Claims are those of a valid token.
type Claims map[string]any

func (c Claims) String(name string) string {
	value, _ := c[name].(string)
	return value
}

// Fetch loads the current public keys.
type Fetch func(context.Context) (jose.JSONWebKeySet, error)

// InternalKeys loads the keys of the tokens that LobeHub's services show each
// other.
func InternalKeys(service oidcv1connect.TokenServiceClient) Fetch {
	return func(ctx context.Context) (set jose.JSONWebKeySet, err error) {
		answer, err := service.GetInternalKeys(ctx, &oidcv1.GetInternalKeysRequest{})
		if err != nil {
			return set, err
		}
		return set, json.Unmarshal([]byte(answer.GetJwks()), &set)
	}
}

// Client asks the OIDC service with the credential of the caller.
func Client(http connect.HTTPClient, address, token string) oidcv1connect.TokenServiceClient {
	return oidcv1connect.NewTokenServiceClient(http, address, Credential(token))
}

// Credential shows the OIDC service who the caller is.
func Credential(token string) connect.ClientOption {
	return connect.WithInterceptors(connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			r.Header().Set("Authorization", "Bearer "+token)
			return next(ctx, r)
		}
	}))
}

const (
	// refreshAfter is how long keys are used before they are loaded again. A key
	// that was withdrawn stops working after that.
	refreshAfter = 10 * time.Minute
	// retryAfter limits how often a token with an unknown key makes the service
	// load them, since anyone can send one.
	retryAfter = 15 * time.Second
	// patience is how long a token with a known key waits for newer keys.
	patience = time.Second
)

// Verifier keeps the keys. The tokens already issued work on while the OIDC
// service does not answer.
type Verifier struct {
	fetch Fetch
	now   func() time.Time

	mu     sync.Mutex
	set    jose.JSONWebKeySet
	loaded time.Time
	tried  time.Time
	err    error
	// loading is closed when the present attempt is over.
	loading chan struct{}
}

func New(fetch Fetch) *Verifier { return NewAt(fetch, time.Now) }

// NewAt is New with a clock of its own, for tests.
func NewAt(fetch Fetch, now func() time.Time) *Verifier { return &Verifier{fetch: fetch, now: now} }

// keys returns the keys that may have made a signature.
func (v *Verifier) keys(ctx context.Context, id string) (jose.JSONWebKeySet, error) {
	loading, known := v.refresh(ctx, id)
	if loading != nil {
		wait := ctx
		if known {
			var stop context.CancelFunc
			wait, stop = context.WithTimeout(ctx, patience)
			defer stop()
		}
		select {
		case <-loading:
		case <-wait.Done():
			if !known {
				return jose.JSONWebKeySet{}, fmt.Errorf("load the public keys: %w", ctx.Err())
			}
		}
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.loaded.IsZero() || v.err != nil && id != "" && len(v.set.Key(id)) == 0 {
		return v.set, fmt.Errorf("load the public keys: %w", v.err)
	}
	return v.set, nil
}

// refresh loads the keys when a token with this key needs that. It returns what
// to wait for, or nil: a token with a known key never waits for an unknown one.
func (v *Verifier) refresh(ctx context.Context, id string) (loading <-chan struct{}, known bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	now := v.now()
	stale := v.loaded.IsZero() || now.Sub(v.loaded) >= refreshAfter
	unknown := id != "" && len(v.set.Key(id)) == 0
	known = !unknown && !v.loaded.IsZero()
	if !stale && !unknown {
		return nil, known
	}
	if v.loading == nil && (v.tried.IsZero() || now.Sub(v.tried) >= retryAfter) {
		v.tried, v.loading = now, make(chan struct{})
		// The answer is for everyone who waits, not only for this request.
		go v.load(context.WithoutCancel(ctx), now, v.loading)
	}
	return v.loading, known
}

func (v *Verifier) load(ctx context.Context, now time.Time, done chan struct{}) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	set, err := v.fetch(ctx)
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.err = err; err == nil {
		v.set, v.loaded = set, now
	}
	v.loading = nil
	close(done)
}

// Verify returns the claims of a token of the expected kind, or of one of
// several: a service that moves to stricter tokens accepts both for a while.
func (v *Verifier) Verify(ctx context.Context, token string, expect ...Expect) (Claims, error) {
	parsed, err := jose.ParseSignedCompact(token, algorithms)
	if err != nil {
		return nil, invalid("it is not a signed token")
	}
	set, err := v.keys(ctx, parsed.Signatures[0].Protected.KeyID)
	if err != nil {
		return nil, err
	}
	return Token(set, token, v.now(), expect...)
}

// Token is Verify for keys that the caller already has.
func Token(set jose.JSONWebKeySet, token string, now time.Time, expect ...Expect) (Claims, error) {
	_, raw, err := keys.Verify(set, token)
	if err != nil {
		return nil, invalid("the signature does not match")
	}
	var claims Claims
	if err := json.Unmarshal(raw, &claims); err != nil {
		return nil, invalid("the claims are not an object")
	}
	if expires, ok := claims["exp"].(float64); !ok || float64(now.Unix()) >= expires {
		return nil, invalid("it has expired")
	}
	if start, ok := claims["nbf"].(float64); ok && float64(now.Unix()) < start {
		return nil, invalid("it is not valid yet")
	}
	err = invalid("no kind of token is expected")
	for _, it := range expect {
		if err = it.refuse(claims, now); err == nil {
			return claims, nil
		}
	}
	return nil, err
}

func (e Expect) refuse(claims Claims, now time.Time) error {
	for name, want := range map[string]string{"iss": e.Issuer, "aud": e.Audience, "purpose": e.Purpose} {
		value, present := claims[name]
		if list, ok := value.([]any); ok && name == "aud" && len(list) == 1 {
			value = list[0]
		}
		if want == "" && present || want != "" && value != want {
			return invalid(name + " is another one")
		}
	}
	required := e.Claims
	if e.Subject {
		required = append([]string{"sub"}, required...)
	}
	for _, name := range required {
		if value := claims[name]; value == nil || value == "" {
			return invalid(name + " is missing")
		}
	}
	if e.MaxTTL > 0 {
		start, ok := claims["iat"].(float64)
		end, _ := claims["exp"].(float64)
		switch {
		case !ok:
			return invalid("iat is missing")
		case start > float64(now.Add(e.Skew).Unix()):
			return invalid("it is from the future")
		case end <= start || end-start > e.MaxTTL.Seconds():
			return invalid("it lasts too long")
		}
	}
	if e.Check != nil {
		if err := e.Check(claims); err != nil {
			return invalid(err.Error())
		}
	}
	return nil
}
