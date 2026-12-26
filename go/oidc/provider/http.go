package provider

import (
	"encoding/json"
	"html"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/metrics"
	"github.com/lobehub/lobehub/go/oidc/clients"
	"github.com/lobehub/lobehub/go/oidc/store"
)

// request is one request to an endpoint.
type request struct {
	*Provider
	w     http.ResponseWriter
	r     *http.Request
	route string
	entry business.Entry
	// base is the address of the endpoints, without a slash at the end.
	base string
	// signedIn is the user of the web app, which the main service tells for
	// requests that it passes on.
	signedIn string
	// needsSession is set when what is issued depends on the session.
	needsSession bool

	params  Params
	client  *clients.Client
	grant   *store.Grant
	account *Account
	session *browserSession
	// openedBefore is set when the user has only allowed the client a resource
	// with a scope of its own, in a grant that this session does not remember.
	openedBefore bool
	// result is the answer of the user, when the browser comes back with one.
	result *store.Result
	// interaction is what the user has answered.
	interaction *store.Interaction
	deviceCode  *store.Token
	// requested are the targets of the access tokens that the client asks for.
	requested []*resource
	// redirectChecked is set when the redirect URI is known to be the client's.
	redirectChecked bool
	unknownClient   bool
	// boundToken is set when the presented access token needs a DPoP proof.
	boundToken bool

	// The answer is written at the end, because the session adds its cookies
	// last.
	status int
	page   []byte
}

type endpoint struct {
	name    string
	methods string
	handle  func(*request) error
	cors    cors
	// event is how an error is named in the log.
	event string
	// answerError replaces the usual answer for an error.
	answerError func(*request, *Error)
}

// cors says which pages may call an endpoint.
type cors struct {
	methods string
	// byClient allows only the origins of the client.
	byClient bool
	expose   string
}

var (
	corsOpen   = cors{methods: "GET"}
	corsClient = cors{methods: "POST", byClient: true, expose: "WWW-Authenticate"}
	// corsUserinfo is for the browser, too.
	corsUserinfo = cors{methods: "GET,POST", byClient: true, expose: "WWW-Authenticate"}
)

func (p *Provider) endpoints() map[string][]endpoint {
	out := map[string][]endpoint{
		"/auth":                {{name: "authorization", methods: "GET", handle: withSession((*request).authorize), answerError: (*request).authorizationError}},
		"/auth/:uid":           {{name: "resume", methods: "GET", handle: withSession((*request).resume), answerError: (*request).authorizationError}},
		"/token":               {{name: "token", methods: "POST", handle: (*request).token, cors: corsClient, event: "grant rejected"}},
		"/token/introspection": {{name: "introspection", methods: "POST", handle: (*request).introspect, cors: corsClient}},
		"/token/revocation":    {{name: "revocation", methods: "POST", handle: (*request).revoke, cors: corsClient}},
		"/me": {
			{name: "userinfo", methods: "GET", handle: withChallenge(true, (*request).userinfo), cors: corsUserinfo},
			{name: "userinfo", methods: "POST", handle: withChallenge(true, (*request).userinfo), cors: corsUserinfo},
		},
		"/device/auth": {{name: "device_authorization", methods: "POST", handle: (*request).authorizeDevice, cors: corsClient}},
		"/device": {
			{name: "code_verification", methods: "GET", handle: withSession((*request).enterCode), answerError: (*request).codeError},
			{name: "code_verification", methods: "POST", handle: withSession((*request).verifyCode), answerError: (*request).codeError},
		},
		"/device/:uid":                      {{name: "device_resume", methods: "GET", handle: withSession((*request).resumeCode), answerError: (*request).codeError}},
		"/session/end":                      {{name: "end_session", methods: "GET", handle: withSession((*request).startLogout)}},
		"/session/end/confirm":              {{name: "end_session_confirm", methods: "POST", handle: withSession((*request).confirmLogout)}},
		"/session/end/success":              {{name: "end_session_success", methods: "GET", handle: (*request).loggedOut}},
		"/jwks":                             {{name: "jwks", methods: "GET", handle: (*request).jwks, cors: corsOpen}},
		"/.well-known/openid-configuration": {{name: "discovery", methods: "GET", handle: (*request).discovery, cors: corsOpen}},
	}
	if p.config.Flags.Registration {
		out["/reg"] = []endpoint{{name: "registration", methods: "POST", handle: (*request).register}}
		out["/reg/:uid"] = []endpoint{{name: "client", methods: "GET", handle: withChallenge(false, (*request).readClient)}}
	}
	return out
}

// forwardedBase is the address of the endpoints behind the main service.
func (p *Provider) forwardedBase() string {
	return clients.Origin(p.config.Deployment.AppURL) + "/oidc"
}

// Forwarded answers what the main service passes on. The paths are the ones the
// client used, below /oidc. The handler has to be reachable for the main
// service only: it believes who is signed in.
func (p *Provider) Forwarded() http.Handler {
	endpoints := p.endpoints()
	api := map[string][]endpoint{
		apiMetadataPath: {{name: "protected_resource", methods: "GET", handle: (*request).describeAPI, cors: corsOpen}},
	}
	base := p.forwardedBase()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		signedIn, err := url.PathUnescape(r.Header.Get(UserHeader))
		if err != nil {
			http.Error(w, UserHeader+" is not valid", http.StatusBadRequest)
			return
		}
		request := &request{
			Provider: p, w: w, r: r,
			entry:    business.Entry{Forwarded: true, Host: r.Header.Get(EntryHeader)},
			base:     base,
			signedIn: signedIn,
		}
		path := r.URL.Path
		if strings.TrimSuffix(path, "/") == apiMetadataPath {
			request.serve(api, apiMetadataPath)
			return
		}
		if path == "/.well-known/oauth-authorization-server/oidc" {
			path = "/oidc/.well-known/openid-configuration"
		}
		path, below := cutPrefixFold(path, "/oidc")
		if !below {
			request.unknown()
			request.send()
			return
		}
		request.serve(endpoints, path)
	})
}

// Direct answers requests on the service's own domain, where the endpoints are
// at the root. Nobody is signed in there: every authorization asks LobeHub who
// the user is.
func (p *Provider) Direct() http.Handler {
	endpoints := p.endpoints()
	endpoints["/.well-known/oauth-authorization-server"] = endpoints["/.well-known/openid-configuration"]
	// The user enters the code of a device in LobeHub.
	delete(endpoints, "/device")
	delete(endpoints, "/device/:uid")
	public := p.config.Deployment.PublicURL
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		request := &request{
			Provider: p, w: w, r: r,
			entry: business.Entry{Host: public.Host},
			base:  clients.Origin(public),
		}
		request.serve(endpoints, r.URL.Path)
	})
}

// Headers that the main service adds to a request that it passes on.
const (
	// EntryHeader is the domain that the client used.
	EntryHeader = "X-Lobe-Oidc-Entry"
	// UserHeader is the user who is signed in to the web app, percent-encoded.
	UserHeader = "X-Lobe-Oidc-User"
	// AppsBeforeHeader is a moment. Apps created since then have to use the
	// service's own domain, and are refused behind the main service.
	AppsBeforeHeader = "X-Lobe-Oidc-Apps-Before"
)

func cutPrefixFold(path, prefix string) (string, bool) {
	if len(path) < len(prefix) || !strings.EqualFold(path[:len(prefix)], prefix) {
		return "", false
	}
	return path[len(prefix):], true
}

func (r *request) serve(endpoints map[string][]endpoint, path string) {
	path = strings.TrimSuffix(path, "/")
	found, variable := slices.Clone(endpoints[strings.ToLower(path)]), ""
	// The last part can be the id of an interaction.
	if cut := strings.LastIndexByte(path, '/'); cut > 0 {
		found, variable = append(found, endpoints[strings.ToLower(path[:cut])+"/:uid"]...), path[cut+1:]
	}
	method := r.r.Method
	for _, it := range found {
		if method == http.MethodOptions && it.cors.methods != "" {
			r.at(it)
			r.preflight(it)
			return
		}
		if method == it.methods || method == http.MethodHead && it.methods == http.MethodGet {
			r.at(it)
			r.r.SetPathValue("uid", variable)
			r.allowOrigin(it.cors)
			if err := it.handle(r); err != nil {
				r.fail(it, err)
			}
			r.send()
			return
		}
	}
	r.unknown()
	r.send()
}

func (r *request) at(it endpoint) {
	r.route = it.name
	metrics.Route(r.r.Context(), it.name)
}

// send writes the answer.
func (r *request) send() {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	r.w.Header().Set("Content-Length", strconv.Itoa(len(r.page)))
	r.w.WriteHeader(r.status)
	if r.r.Method != http.MethodHead {
		_, _ = r.w.Write(r.page)
	}
}

func (r *request) unknown() {
	r.w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	r.status, r.page = http.StatusNotFound, []byte("Not Found")
}

func (r *request) allowOrigin(rule cors) {
	if rule.methods == "" {
		return
	}
	header := r.w.Header()
	header.Set("Vary", "Origin")
	origin := r.r.Header.Get("Origin")
	if origin == "" {
		origin = "*"
	}
	header.Set("Access-Control-Allow-Origin", origin)
	if rule.expose != "" {
		header.Set("Access-Control-Expose-Headers", rule.expose)
	}
}

func (r *request) preflight(it endpoint) {
	header := r.w.Header()
	header.Set("Vary", "Origin")
	if r.r.Header.Get("Access-Control-Request-Method") != "" {
		r.allowOrigin(cors{methods: it.cors.methods})
		header.Set("Access-Control-Max-Age", "3600")
		header.Set("Access-Control-Allow-Methods", it.cors.methods)
		if asked := r.r.Header.Get("Access-Control-Request-Headers"); asked != "" {
			header.Set("Access-Control-Allow-Headers", asked)
		}
	}
	r.w.WriteHeader(http.StatusNoContent)
}

// identified is called when the client of the request is known.
func (r *request) identified(client *clients.Client) error {
	r.client = client
	origin := r.r.Header.Get("Origin")
	if origin == "" || r.w.Header().Get("Access-Control-Allow-Origin") == "" || r.route == "jwks" || r.route == "discovery" {
		return nil
	}
	allowed := client.AllowsOrigin(origin)
	switch client.ID {
	case reviewClientID:
		// The page under review can be anywhere.
		allowed = true
	case ExtensionClientID:
		allowed = origin == "chrome-extension://"+extensionID
	}
	if !allowed {
		r.w.Header().Del("Access-Control-Allow-Origin")
		return invalidRequest("origin %s not allowed for client: %s", origin, client.ID)
	}
	return nil
}

// checkEntry refuses an app that has to use the service's own domain. Its owner
// was never told the address of the main service, or has said that nothing uses
// it any more, so no login gets lost.
func (r *request) checkEntry() error {
	if r.client.IssuerSetAt.IsZero() {
		return nil
	}
	return r.checkAge(r.client.IssuerSetAt)
}

// checkAge does so for an app that got its issuer then, which may not exist yet.
// What counts is where the app asked: its user enters the code of a device in
// LobeHub.
func (r *request) checkAge(issuerSetAt time.Time) error {
	public := r.config.Deployment.PublicURL
	limit := r.r.Header.Get(AppsBeforeHeader)
	if public == nil || limit == "" || !grantEntry(r.entry, r.deviceCode).Forwarded {
		return nil
	}
	before, err := time.Parse(time.RFC3339, limit)
	if err != nil {
		slog.ErrorContext(r.r.Context(), "a header of the main service is not valid", "header", AppsBeforeHeader, "error", err)
		return nil
	}
	if issuerSetAt.Before(before) {
		return nil
	}
	return protocolError("unauthorized_client", "this app has to use the issuer "+clients.Origin(public))
}

func (r *request) json(status int, body any) error {
	return r.jsonAs("application/json; charset=utf-8", status, body)
}

func (r *request) jsonAs(kind string, status int, body any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	r.w.Header().Set("Content-Type", kind)
	r.status, r.page = status, data
	return nil
}

func (r *request) html(status int, page string) error {
	r.w.Header().Set("Content-Type", "text/html; charset=utf-8")
	r.status, r.page = status, []byte(page)
	return nil
}

func (r *request) redirect(status int, to string) error {
	r.w.Header().Set("Location", to)
	return r.html(status, "Redirecting to "+html.EscapeString(to)+".")
}

func (r *request) noStore() { r.w.Header().Set("Cache-Control", "no-store") }

// fail answers with an error: a page for a browser, JSON for everyone else.
func (r *request) fail(it endpoint, err error) {
	answer := answerOf(err)
	r.log(it, answer, err)
	switch {
	case it.answerError != nil:
		it.answerError(r, answer)
	default:
		r.plainError(answer)
	}
}

func (r *request) plainError(answer *Error) {
	if prefersPage(r.r.Header.Get("Accept")) {
		r.showError(answer)
		return
	}
	_ = r.json(answer.Status, answer.body())
}

func (r *request) log(it endpoint, answer *Error, err error) {
	attributes := []any{
		"route", it.name, "error", answer.Code, "description", answer.Description,
		"grantType", r.params.get("grant_type"), "status", answer.Status,
	}
	if r.client != nil {
		attributes = append(attributes, "clientId", r.client.ID)
	}
	if answer.Detail != "" {
		attributes = append(attributes, "detail", answer.Detail)
	}
	switch {
	case r.r.Context().Err() != nil:
		// Nobody waits for the answer, which is no failure of the service.
		slog.InfoContext(r.r.Context(), "request abandoned", append(attributes, "cause", err)...)
	case answer.Status >= http.StatusInternalServerError:
		slog.ErrorContext(r.r.Context(), "request failed", append(attributes, "cause", err)...)
	case it.event != "":
		slog.WarnContext(r.r.Context(), it.event, attributes...)
	}
}

// showError sends the browser to LobeHub's page for errors.
func (r *request) showError(answer *Error) {
	pairs := []pair{{"error", answer.Code}}
	if answer.Description != "" {
		pairs = append(pairs, pair{"error_description", answer.Description})
	}
	_ = r.redirect(http.StatusFound, r.site()+"/oauth/error?"+encode(pairs))
}

// site is where LobeHub's pages are. They are on the same domain as an endpoint
// that the main service passed on, whatever that domain is.
func (r *request) site() string {
	if r.entry.Forwarded {
		return ""
	}
	if pages := r.slots.Pages; pages != nil {
		return clients.Origin(pages(r.config.Deployment))
	}
	return clients.Origin(r.config.Deployment.AppURL)
}

// prefersPage tells whether the client would rather have HTML than JSON.
func prefersPage(accept string) bool {
	type match struct {
		quality     float64
		specificity int
		position    int
	}
	best := func(kind, subtype string) match {
		out := match{position: 1 << 30}
		for i, part := range strings.Split(accept, ",") {
			fields := strings.Split(part, ";")
			name := strings.ToLower(strings.TrimSpace(fields[0]))
			specificity := slices.Index([]string{"*/*", kind + "/*", kind + "/" + subtype}, name) + 1
			if specificity == 0 {
				continue
			}
			quality := 1.0
			for _, field := range fields[1:] {
				if value, ok := strings.CutPrefix(strings.TrimSpace(field), "q="); ok {
					quality, _ = strconv.ParseFloat(value, 64)
				}
			}
			if specificity > out.specificity {
				out = match{quality, specificity, i}
			}
		}
		return out
	}
	asJSON, asHTML := best("application", "json"), best("text", "html")
	if asHTML.quality != asJSON.quality {
		return asHTML.quality > asJSON.quality
	}
	if asHTML.specificity != asJSON.specificity {
		return asHTML.specificity > asJSON.specificity
	}
	return asHTML.position < asJSON.position
}

// challenge adds a WWW-Authenticate header.
func (r *request) challenge(scheme string, err *Error) {
	quote := strings.NewReplacer(`\`, `\\`, `"`, `\"`)
	value := scheme + ` realm="` + quote.Replace(r.issuer()) + `"`
	if err != nil {
		value += `, error="` + quote.Replace(err.Code) + `", error_description="` + quote.Replace(err.Description) + `"`
		if err.Scope != "" {
			value += `, scope="` + quote.Replace(err.Scope) + `"`
		}
	}
	if scheme == "DPoP" {
		value += `, algs="` + proofAlgorithmNames() + `"`
	}
	r.w.Header().Add("WWW-Authenticate", value)
}
