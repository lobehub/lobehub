package store

import (
	"encoding/json"
	"slices"
	"strings"
)

// The JSON of the rows is shared with the implementation in Node, which writes
// what oidc-provider keeps for each model. The field names are a contract: a
// row written by one implementation is read by the other.

// Meta is what every row has.
type Meta struct {
	ID       string `json:"jti"`
	Kind     string `json:"kind"`
	IssuedAt int64  `json:"iat"`
	Expires  int64  `json:"exp,omitempty"`
}

// Token is an authorization code, an opaque access token, a refresh token or a
// device code. Each kind uses some of the fields.
type Token struct {
	Meta
	AccountID string `json:"accountId,omitempty"`
	ClientID  string `json:"clientId,omitempty"`
	GrantID   string `json:"grantId,omitempty"`
	// GrantType lists the grant types that led here, separated by spaces.
	GrantType  string  `json:"gty,omitempty"`
	Scope      *string `json:"scope,omitempty"`
	SessionUID string  `json:"sessionUid,omitempty"`
	SessionID  string  `json:"sid,omitempty"`
	// ExpiresWithSession ends the token with the session it came from.
	ExpiresWithSession bool            `json:"expiresWithSession,omitempty"`
	Resource           Resource        `json:"resource,omitempty"`
	Claims             json.RawMessage `json:"claims,omitempty"`
	AuthTime           int64           `json:"authTime,omitempty"`
	Nonce              string          `json:"nonce,omitempty"`
	ACR                string          `json:"acr,omitempty"`
	AMR                []string        `json:"amr,omitempty"`
	// KeyThumbprint binds a token to the DPoP key of the client.
	KeyThumbprint string `json:"jkt,omitempty"`

	// Access tokens.
	Audience Resource       `json:"aud,omitempty"`
	Extra    map[string]any `json:"extra,omitempty"`

	// Authorization codes.
	RedirectURI         string `json:"redirectUri,omitempty"`
	CodeChallenge       string `json:"codeChallenge,omitempty"`
	CodeChallengeMethod string `json:"codeChallengeMethod,omitempty"`
	CodeKeyThumbprint   string `json:"dpopJkt,omitempty"`

	// Refresh tokens.
	Rotations       *int  `json:"rotations,omitempty"`
	InitialIssuedAt int64 `json:"iiat,omitempty"`

	// Device codes.
	Params   map[string]any `json:"params,omitempty"`
	UserCode *string        `json:"userCode,omitempty"`
	InFlight *bool          `json:"inFlight,omitempty"`
	// Claim is the request that has the code while it is in flight. Node never
	// writes it.
	Claim            string          `json:"lobeClaim,omitempty"`
	DeviceInfo       json.RawMessage `json:"deviceInfo,omitempty"`
	Error            string          `json:"error,omitempty"`
	ErrorDescription string          `json:"errorDescription,omitempty"`
	// Host is the domain where the device asked, and Direct is true when that was
	// the service's own. Node writes neither.
	Direct bool   `json:"lobeDirect,omitempty"`
	Host   string `json:"lobeHost,omitempty"`
}

// Scopes returns the granted scopes in their order.
func (t Token) Scopes() []string {
	if t.Scope == nil {
		return nil
	}
	return strings.Fields(*t.Scope)
}

// Resource is one value or a list, as in the "resource" parameter and the
// "aud" claim.
type Resource []string

func (r Resource) MarshalJSON() ([]byte, error) {
	if len(r) == 1 {
		return json.Marshal(r[0])
	}
	return json.Marshal([]string(r))
}

func (r *Resource) UnmarshalJSON(data []byte) error {
	var one string
	if err := json.Unmarshal(data, &one); err == nil {
		*r = Resource{one}
		return nil
	}
	return json.Unmarshal(data, (*[]string)(r))
}

// Session is what one browser has signed in to.
type Session struct {
	Meta
	UID       string   `json:"uid"`
	AccountID string   `json:"accountId,omitempty"`
	LoginTime int64    `json:"loginTs,omitempty"`
	Transient bool     `json:"transient,omitempty"`
	ACR       string   `json:"acr,omitempty"`
	AMR       []string `json:"amr,omitempty"`
	// State belongs to a form that was shown, such as the device code page.
	State          *FormState                `json:"state,omitempty"`
	Authorizations map[string]*ClientSession `json:"authorizations,omitempty"`
}

// FormState protects a form of the service against requests from other sites.
type FormState struct {
	Secret                string  `json:"secret,omitempty"`
	ClientID              string  `json:"clientId,omitempty"`
	PostLogoutRedirectURI string  `json:"postLogoutRedirectUri,omitempty"`
	State                 *string `json:"state,omitempty"`
}

// ClientSession is one client in a session.
type ClientSession struct {
	SID            string `json:"sid,omitempty"`
	GrantID        string `json:"grantId,omitempty"`
	PersistsLogout bool   `json:"persistsLogout,omitempty"`
}

// Client returns the state of a client, creating it when it is missing.
func (s *Session) Client(id string) *ClientSession {
	if s.Authorizations == nil {
		s.Authorizations = map[string]*ClientSession{}
	}
	if s.Authorizations[id] == nil {
		s.Authorizations[id] = &ClientSession{}
	}
	return s.Authorizations[id]
}

// GrantOf returns the grant of a client, or "".
func (s *Session) GrantOf(client string) string {
	if it := s.Authorizations[client]; it != nil {
		return it.GrantID
	}
	return ""
}

// Interaction waits for an answer from the user.
type Interaction struct {
	Meta
	// AccountID is the user of the web app who started it. Node records it.
	AccountID  string              `json:"accountId,omitempty"`
	ReturnTo   string              `json:"returnTo,omitempty"`
	Prompt     Prompt              `json:"prompt"`
	Params     map[string]any      `json:"params"`
	Session    *InteractionSession `json:"session,omitempty"`
	GrantID    string              `json:"grantId,omitempty"`
	CID        string              `json:"cid,omitempty"`
	DeviceCode string              `json:"deviceCode,omitempty"`
	// DeviceClaim is the claim of the code that the answer is for. Node never
	// writes it.
	DeviceClaim    string          `json:"lobeClaim,omitempty"`
	LastSubmission *Result         `json:"lastSubmission,omitempty"`
	Result         *Result         `json:"result,omitempty"`
	Trusted        json.RawMessage `json:"trusted,omitempty"`
	ParentID       string          `json:"parJti,omitempty"`
	// Direct is true for an authorization that started on the service's own
	// domain, and Host is the domain that it started on. Node writes neither.
	Direct bool   `json:"lobeDirect,omitempty"`
	Host   string `json:"lobeHost,omitempty"`
	// Secret is known to the browser that answered. Only with Direct.
	Secret string `json:"lobeSecret,omitempty"`
}

type InteractionSession struct {
	AccountID string   `json:"accountId,omitempty"`
	UID       string   `json:"uid,omitempty"`
	Cookie    string   `json:"cookie,omitempty"`
	ACR       string   `json:"acr,omitempty"`
	AMR       []string `json:"amr,omitempty"`
}

// Prompt says what is asked and why.
type Prompt struct {
	Name    string         `json:"name"`
	Reasons []string       `json:"reasons"`
	Details map[string]any `json:"details"`
}

// Result is the answer of the user.
type Result struct {
	Login   *LoginResult   `json:"login,omitempty"`
	Consent *ConsentResult `json:"consent,omitempty"`

	Error            string `json:"error,omitempty"`
	ErrorDescription string `json:"error_description,omitempty"`
}

type LoginResult struct {
	AccountID string `json:"accountId"`
	Remember  *bool  `json:"remember,omitempty"`
	// Time is when the user signed in. The time of the answer when missing.
	Time int64 `json:"ts,omitempty"`
}

type ConsentResult struct {
	GrantID string `json:"grantId,omitempty"`
}

// Grant is what an account allowed a client.
type Grant struct {
	Meta
	AccountID string            `json:"accountId"`
	ClientID  string            `json:"clientId"`
	OpenID    *OpenIDGrant      `json:"openid,omitempty"`
	Resources map[string]string `json:"resources,omitempty"`
	Rejected  json.RawMessage   `json:"rejected,omitempty"`
	RAR       json.RawMessage   `json:"rar,omitempty"`
	// Issuer is the issuer in every token of the grant. It is chosen when the
	// grant is created and never changes: clients compare it.
	Issuer string `json:"lobeIssuer,omitempty"`
}

type OpenIDGrant struct {
	Scope  string   `json:"scope,omitempty"`
	Claims []string `json:"claims,omitzero"`
}

// Clean removes what allows nothing, as Node does before it stores a grant.
func (g *Grant) Clean() {
	if g.OpenID != nil && g.OpenID.Scope == "" && len(g.OpenID.Claims) == 0 {
		g.OpenID = nil
	}
	for resource, scope := range g.Resources {
		if scope == "" {
			delete(g.Resources, resource)
		}
	}
	if len(g.Resources) == 0 {
		g.Resources = nil
	}
}

// AddScope allows more OpenID scopes.
func (g *Grant) AddScope(scopes ...string) {
	if g.OpenID == nil {
		g.OpenID = &OpenIDGrant{}
	}
	g.OpenID.Scope = merge(g.OpenID.Scope, scopes)
}

// AddResourceScope allows more scopes of a resource.
func (g *Grant) AddResourceScope(resource string, scopes ...string) {
	if g.Resources == nil {
		g.Resources = map[string]string{}
	}
	g.Resources[resource] = merge(g.Resources[resource], scopes)
}

// Scopes returns the OpenID scopes.
func (g *Grant) Scopes() []string {
	if g.OpenID == nil {
		return nil
	}
	return strings.Fields(g.OpenID.Scope)
}

func merge(have string, add []string) string {
	out := strings.Fields(have)
	for _, scope := range add {
		if scope != "" && !slices.Contains(out, scope) {
			out = append(out, scope)
		}
	}
	return strings.Join(out, " ")
}
