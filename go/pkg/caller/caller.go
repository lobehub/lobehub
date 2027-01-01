// Package caller identifies which internal service sent a request.
package caller

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"connectrpc.com/connect"
)

const minTokenLength = 32

var namePattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}$`)

type credential struct {
	name   string
	digest [sha256.Size]byte
}

// Credentials are the tokens that callers present.
type Credentials []credential

// ParseCredentials reads "name=token" pairs separated by commas. Every caller
// has a token of its own. To replace one without downtime, list the caller
// twice, with the old and the new token.
//
// An error names an entry only by its position: a token in the wrong place
// would otherwise end up in the log.
func ParseCredentials(value string) (Credentials, error) {
	var out Credentials
	owners := map[[sha256.Size]byte]string{}
	for i, pair := range strings.Split(value, ",") {
		pair = strings.TrimSpace(pair)
		if pair == "" {
			continue
		}
		name, token, ok := strings.Cut(pair, "=")
		name, token = strings.TrimSpace(name), strings.TrimSpace(token)
		if !ok || !namePattern.MatchString(name) {
			return nil, fmt.Errorf("entry %d is not name=token with a name of lowercase letters, digits and hyphens", i+1)
		}
		if len(token) < minTokenLength {
			return nil, fmt.Errorf("the token of entry %d is shorter than %d characters", i+1, minTokenLength)
		}
		if strings.ContainsFunc(token, func(r rune) bool { return r <= ' ' || r > '~' }) {
			return nil, fmt.Errorf("the token of entry %d has characters other than visible ASCII", i+1)
		}
		digest := sha256.Sum256([]byte(token))
		if owner, taken := owners[digest]; taken && owner != name {
			return nil, fmt.Errorf("entry %d has the token of another caller", i+1)
		}
		owners[digest] = name
		out = append(out, credential{name: name, digest: digest})
	}
	if len(out) == 0 {
		return nil, errors.New("no caller is configured")
	}
	return out, nil
}

// Of are the credentials of one caller, whose token has been checked. Without a
// token there are none.
func Of(name, token string) Credentials {
	if token == "" {
		return nil
	}
	return Credentials{{name: name, digest: sha256.Sum256([]byte(token))}}
}

// MainService is the caller that shows the pages and passes on the requests of
// clients. Its credential has this name.
const MainService = "lobehub"

// APIService is the caller that answers browsers and apps below /rpc.
const APIService = "api"

func (c Credentials) identify(token string) (string, bool) {
	digest := sha256.Sum256([]byte(token))
	name, found := "", false
	for _, it := range c {
		if subtle.ConstantTimeCompare(it.digest[:], digest[:]) == 1 {
			name, found = it.name, true
		}
	}
	return name, found
}

type key struct{}

// Name returns the caller of the request, or "" outside of one.
func Name(ctx context.Context) string {
	name, _ := ctx.Value(key{}).(string)
	return name
}

// With says who has sent a request, for Name.
func With(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, key{}, name)
}

// Require refuses a request without the token of a known caller.
func (c Credentials) Require(next http.Handler) http.Handler {
	errs := connect.NewErrorWriter()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := c.Sender(r)
		if name == "" {
			err := connect.NewError(connect.CodeUnauthenticated, errors.New("unknown caller"))
			if errs.IsSupported(r) {
				_ = errs.Write(w, r, err)
			} else {
				http.Error(w, err.Message(), http.StatusUnauthorized)
			}
			return
		}
		next.ServeHTTP(w, r.WithContext(With(r.Context(), name)))
	})
}

// Sender returns the caller of an RPC, by the token in "Authorization", or "".
func (c Credentials) Sender(r *http.Request) string {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return ""
	}
	name, _ := c.identify(token)
	return name
}

// CredentialHeader carries the token of the main service in a request that it
// passes on, because "Authorization" belongs to the client there.
const (
	CredentialHeader = "X-Lobe-Oidc-Credential"
	refusedHeader    = "X-Lobe-Oidc-Refused"
)

// RequireForwarder refuses a request that the main service did not pass on. The
// next handler does not see the token.
func (c Credentials) RequireForwarder(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if name, _ := c.identify(r.Header.Get(CredentialHeader)); name != MainService {
			// The main service must not mistake this for an answer to its client.
			w.Header().Set(refusedHeader, "1")
			http.Error(w, "unknown caller", http.StatusUnauthorized)
			return
		}
		r.Header.Del(CredentialHeader)
		next.ServeHTTP(w, r)
	})
}

// Only refuses every caller except one.
func Only(name string) connect.Interceptor {
	return connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			if Name(ctx) != name {
				return nil, connect.NewError(connect.CodePermissionDenied, errors.New("this caller may not use the service"))
			}
			return next(ctx, r)
		}
	})
}
