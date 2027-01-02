package provider

import (
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

var noTokenProvided = "no access token provided"

var spaces = regexp.MustCompile(` +`)

// bearer returns the token that a request presents. withProof allows a token
// that is bound to a DPoP key.
func (r *request) bearer(withProof bool) (string, error) {
	header := r.r.Header.Get("Authorization")
	given := r.params.list("access_token")
	if len(given) > 1 {
		return "", invalidRequest("'access_token' parameter must not be provided twice")
	}
	proof := withProof && r.r.Header.Get("DPoP") != ""
	switch {
	case header != "" && len(given) > 0:
		return "", invalidRequest("access token must only be provided using one mechanism")
	case header == "" && len(given) == 0:
		err := invalidToken(noTokenProvided)
		err.Description = noTokenProvided
		return "", err
	case header == "" && proof:
		return "", invalidRequest("`DPoP` tokens must be provided via an authorization header")
	case header == "":
		return given[0], nil
	}
	parts := spaces.Split(header, -1)
	if len(parts) != 2 {
		return "", invalidRequest("invalid authorization header value format")
	}
	switch scheme := strings.ToLower(parts[0]); {
	case proof && scheme != "dpop":
		return "", invalidRequest("authorization header scheme must be `DPoP` when DPoP is used")
	case !proof && scheme == "dpop":
		return "", invalidRequest("`DPoP` header not provided")
	case !proof && scheme != "bearer":
		return "", invalidRequest("authorization header scheme must be `Bearer`")
	}
	return parts[1], nil
}

var aboutProof = regexp.MustCompile(`(?i)dpop`)

func proofAlgorithmNames() string {
	var out []string
	for _, it := range proofAlgorithms {
		out = append(out, string(it))
	}
	return strings.Join(out, " ")
}

// withChallenge explains an error in the WWW-Authenticate header (RFC 6750 and
// RFC 9449).
func withChallenge(proofs bool, next func(*request) error) func(*request) error {
	return func(r *request) error {
		err := next(r)
		if err == nil {
			return nil
		}
		answer := answerOf(err)
		if answer.Status >= http.StatusInternalServerError || !proofs && answer.Status != http.StatusUnauthorized {
			return err
		}
		if answer.Description == noTokenProvided {
			r.challenge("Bearer", nil)
			if proofs {
				r.challenge("DPoP", nil)
			}
			return err
		}
		scheme := "Bearer"
		if proofs && (aboutProof.MatchString(answer.Description) || r.boundToken || r.r.Header.Get("DPoP") != "") {
			scheme = "DPoP"
		}
		if answer.Code == "invalid_dpop_proof" {
			answer.Status = http.StatusUnauthorized
		}
		r.challenge(scheme, answer)
		return answer
	}
}

func insufficientScope(description, scope string) *Error {
	return &Error{Status: http.StatusForbidden, Code: "insufficient_scope", Description: description, Scope: scope}
}

// userinfo returns the claims about the user that an opaque access token
// allows.
func (r *request) userinfo() error {
	r.noStore()
	values := query(r.r.URL.RawQuery)
	if r.r.Method == http.MethodPost {
		var err error
		if values, err = form(r.r); err != nil {
			return err
		}
	}
	r.params = pick(values, "scope", "access_token")
	if r.r.Method != http.MethodPost {
		delete(r.params, "access_token")
	}
	if err := r.params.repeated([]string{"scope"}); err != nil {
		return err
	}
	token, err := r.presentedAccess()
	if err != nil {
		return err
	}
	scopes := token.Scopes()
	asked := scopes
	if r.params.has("scope") {
		if !scopeSyntax.MatchString(r.params.get("scope")) {
			return invalidRequest("scope contains invalid characters")
		}
		asked = r.params.scopes()
		if err := requireScopes(asked, scopes); err != nil {
			return err
		}
	}
	if err := r.useTokenOwner(token); err != nil {
		return err
	}
	allowed := r.grant.Scopes()
	if !slices.Contains(allowed, "openid") {
		return insufficientScope("access token missing openid scope", "openid")
	}
	if r.params.has("scope") {
		if err := requireScopes(asked, allowed); err != nil {
			return err
		}
	}
	return r.json(http.StatusOK, r.account.claims(strings.Fields(within(allowed, asked))))
}

func requireScopes(asked, have []string) error {
	missing := slices.DeleteFunc(slices.Clone(asked), func(scope string) bool { return slices.Contains(have, scope) })
	if len(missing) > 0 {
		return insufficientScope("access token missing requested scope", strings.Join(missing, " "))
	}
	return nil
}

// presentedAccess returns the access token of the request, if it is for this
// endpoint.
func (r *request) presentedAccess() (*store.Token, error) {
	value, err := r.bearer(true)
	if err != nil {
		return nil, err
	}
	key, err := r.proof(value)
	if err != nil {
		return nil, err
	}
	ctx := r.r.Context()
	token, err := r.store.Token(ctx, store.AccessToken, value)
	if err != nil {
		return nil, err
	}
	if token != nil && token.ExpiresWithSession {
		alive, err := r.sessionAlive(ctx, token)
		if err != nil {
			return nil, err
		}
		if !alive {
			token = nil
		}
	}
	if token == nil {
		return nil, invalidToken("access token not found")
	}
	r.boundToken = token.KeyThumbprint != ""
	switch {
	case !slices.Contains(token.Scopes(), "openid"):
		return nil, insufficientScope("access token missing openid scope", "openid")
	case key != "" && !r.boundToken:
		return nil, invalidToken("access token is not sender-constrained but proof of possession was provided")
	case r.boundToken && token.KeyThumbprint != key:
		return nil, invalidToken("failed jkt verification")
	case len(token.Audience) > 0:
		return nil, invalidToken("token audience prevents accessing the userinfo endpoint")
	}
	return token, nil
}

// useTokenOwner loads the client, the user and the grant of an access token.
func (r *request) useTokenOwner(token *store.Token) error {
	ctx := r.r.Context()
	client, err := r.Client(ctx, token.ClientID)
	if err != nil {
		return err
	}
	if client == nil {
		return invalidToken("associated client not found")
	}
	if err := r.identified(client); err != nil {
		return err
	}
	if r.account, err = r.host.Account(ctx, token.AccountID); err != nil {
		return err
	}
	if r.account == nil {
		return invalidToken("associated account not found")
	}
	grant, err := r.store.Grant(ctx, token.GrantID)
	if err != nil {
		return err
	}
	switch {
	case grant == nil:
		return invalidToken("grant not found")
	case grant.ClientID != token.ClientID:
		return invalidToken("clientId mismatch")
	case grant.AccountID != token.AccountID:
		return invalidToken("accountId mismatch")
	}
	r.grant = grant
	return nil
}
