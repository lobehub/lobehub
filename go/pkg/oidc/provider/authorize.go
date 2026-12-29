package provider

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// authorizationParams are the parameters of an authorization request. A device
// has no redirect, so its request has fewer.
var (
	commonParams = []string{
		"acr_values", "claims_locales", "client_id", "display", "id_token_hint", "login_hint", "max_age", "nonce",
		"registration", "request", "request_uri", "resource", "scope", "ui_locales",
	}
	redirectParams = []string{
		"code_challenge", "code_challenge_method", "dpop_jkt", "prompt", "redirect_uri", "response_mode", "response_type", "state",
	}
	// openIDParams mean something only for OpenID.
	openIDParams = []string{"acr_values", "claims_locales", "id_token_hint", "max_age", "nonce"}
)

func (r *request) allowedParams() []string {
	if r.route == "authorization" || r.route == "resume" {
		return slices.Concat(commonParams, redirectParams)
	}
	return slices.Clone(commonParams)
}

// storedParams returns the parameters of a request that goes on. The one of a
// device has a prompt only when checkMaxAge has set it.
func (r *request) storedParams(params Params) Params {
	return pickAgain(params, append(r.allowedParams(), "prompt"))
}

// single reports the parameters that were repeated. Only "resource" may be.
func (r *request) single() error {
	names := slices.DeleteFunc(r.allowedParams(), func(name string) bool { return name == "resource" })
	slices.Sort(names)
	return r.params.repeated(names)
}

// authorize starts an authorization in the browser.
func (r *request) authorize() error {
	r.noStore()
	r.params = pick(query(r.r.URL.RawQuery), r.allowedParams()...)
	if err := r.single(); err != nil {
		return err
	}
	if err := r.refuseUnsupported(); err != nil {
		return err
	}
	if err := r.useClient(); err != nil {
		return err
	}
	for _, check := range []func() error{
		r.checkResponseMode, r.useOnlyRedirect,
		func() error { return r.params.require("response_type", "client_id") },
		r.refuseRegistration, r.checkResponseType, r.requireRedirect,
		r.useDefaults, r.checkPrompt, r.checkScope, r.checkOpenID, r.checkRedirect, r.checkChallenge,
		r.useResources, r.checkMaxAge, r.checkHint,
	} {
		if err := check(); err != nil {
			return err
		}
	}
	return r.decide(r.respond)
}

// decide asks the user what is still open, or else goes on to done.
func (r *request) decide(done func() error) error {
	if err := r.useSessionAccount(); err != nil {
		return err
	}
	if err := r.useSessionGrant(); err != nil {
		return err
	}
	open, err := r.openPrompt()
	if err != nil {
		return err
	}
	if open != nil && open.Name == "consent" {
		allowed, err := r.allowedBefore()
		if err != nil {
			return err
		}
		if open = nil; !allowed {
			open = r.consentPrompt()
		}
	}
	if open != nil {
		return r.ask(open)
	}
	if err := r.checkGranted(); err != nil {
		return err
	}
	return done()
}

func (r *request) refuseUnsupported() error {
	if r.params.has("request") {
		return protocolError("request_not_supported", "")
	}
	if r.params.has("request_uri") {
		return protocolError("request_uri_not_supported", "")
	}
	return nil
}

func (r *request) refuseRegistration() error {
	if r.params.has("registration") {
		return protocolError("registration_not_supported", "")
	}
	return nil
}

// useClient loads the client that the parameters name.
func (r *request) useClient() error {
	if err := r.params.require("client_id"); err != nil {
		return err
	}
	client, err := r.Client(r.r.Context(), r.params.get("client_id"))
	if err != nil {
		return err
	}
	if client == nil {
		r.unknownClient = true
		return unknownClient()
	}
	if err := r.identified(client); err != nil {
		return err
	}
	return r.checkEntry()
}

func unknownClient() *Error {
	err := protocolError("invalid_client", "client is invalid")
	err.Detail = "client not found"
	return err
}

func (r *request) responseMode() string {
	if mode := r.params.get("response_mode"); mode != "" {
		return mode
	}
	return defaultMode(r.params.get("response_type"))
}

func defaultMode(responseType string) string {
	if strings.Contains(responseType, "token") {
		return "fragment"
	}
	return "query"
}

var responseModes = []string{"query", "fragment", "form_post"}

func (r *request) checkResponseMode() error {
	mode := r.responseMode()
	if !slices.Contains(responseModes, mode) {
		delete(r.params, "response_mode")
		return protocolError("unsupported_response_mode", "unsupported response_mode requested")
	}
	if mode == "query" && defaultMode(r.params.get("response_type")) == "fragment" {
		return invalidRequest("requested response_mode is not allowed for the requested response_type")
	}
	return nil
}

// useOnlyRedirect lets a client with one redirect URI leave it out.
func (r *request) useOnlyRedirect() error {
	if !r.params.has("redirect_uri") && len(r.client.RedirectURIs) == 1 {
		r.redirectChecked = true
		r.params["redirect_uri"] = r.client.RedirectURIs[0]
	}
	return nil
}

func (r *request) checkResponseType() error {
	kinds := strings.Split(r.params.get("response_type"), " ")
	slices.Sort(kinds)
	kind := strings.Join(slices.Compact(kinds), " ")
	r.params["response_type"] = kind
	if !slices.Contains(clients.ResponseTypes, kind) {
		return protocolError("unsupported_response_type", "unsupported response_type requested")
	}
	if !r.client.AllowsResponse(kind) {
		return invalidRequest("requested response_type is not allowed for this client")
	}
	return nil
}

func (r *request) requireRedirect() error {
	names := []string{"redirect_uri"}
	if strings.Contains(r.params.get("response_type"), "id_token") {
		names = append(names, "nonce")
	}
	return r.params.require(names...)
}

// prompts returns what the client wants the user to be asked.
func (r *request) prompts() []string {
	if !r.params.has("prompt") {
		return nil
	}
	var out []string
	for _, it := range strings.Split(r.params.get("prompt"), " ") {
		if !slices.Contains(out, it) {
			out = append(out, it)
		}
	}
	return out
}

func (r *request) checkPrompt() error {
	prompts := r.prompts()
	for _, it := range prompts {
		if it != "none" && it != "login" && it != "consent" {
			return invalidRequest("unsupported prompt value requested")
		}
	}
	if slices.Contains(prompts, "none") && len(prompts) != 1 {
		return invalidRequest("prompt none must only be used alone")
	}
	return nil
}

func (r *request) checkScope() error {
	if r.params.has("scope") && !scopeSyntax.MatchString(r.params.get("scope")) {
		return invalidScope("scope contains invalid characters", "")
	}
	redirects := r.route == "authorization"
	var scopes []string
	for _, scope := range r.params.scopes() {
		if slices.Contains(scopes, scope) {
			continue
		}
		// A refresh token is only for a client that the user agreed to right now.
		if scope == "offline_access" && (!r.client.AllowsGrant(clients.GrantRefreshToken) ||
			redirects && (!strings.Contains(r.params.get("response_type"), "code") || !slices.Contains(r.prompts(), "consent"))) {
			continue
		}
		scopes = append(scopes, scope)
	}
	delete(r.params, "scope")
	if len(scopes) > 0 {
		r.params["scope"] = strings.Join(scopes, " ")
	}
	return r.checkClientScopes(scopes)
}

// useDefaults fills in what the client has registered for its requests.
func (r *request) useDefaults() error {
	if age := r.client.DefaultMaxAge; age != nil && !r.params.has("max_age") {
		r.params["max_age"] = strconv.FormatInt(*age, 10)
	}
	if r.client.Document && r.route == "authorization" {
		r.askForOfflineAccess()
	}
	return nil
}

// askForOfflineAccess asks the user as if the client had said "prompt=consent",
// without which checkScope takes offline_access, and so the refresh token, away.
// A client with a document of its own was written for any server and cannot know
// that: ChatGPT leaves the prompt out. OpenID Connect Core, section 11, leaves
// such conditions to the server.
func (r *request) askForOfflineAccess() {
	prompts, scope := r.prompts(), strings.Fields(r.client.Scope)
	if slices.Contains(prompts, "none") || slices.Contains(prompts, "consent") || // Nobody may be asked with "none".
		!slices.Contains(r.params.scopes(), "offline_access") ||
		!slices.Contains(strings.Split(r.params.get("response_type"), " "), "code") ||
		!r.client.AllowsGrant(clients.GrantRefreshToken) ||
		// Kept, a scope that the document leaves out would fail the whole sign-in.
		len(scope) > 0 && !slices.Contains(scope, "offline_access") {
		return
	}
	r.params["prompt"] = strings.Join(append(prompts, "consent"), " ")
}

func (r *request) checkOpenID() error {
	if slices.Contains(r.params.scopes(), "openid") {
		return nil
	}
	if strings.Contains(r.params.get("response_type"), "id_token") {
		return invalidRequest("openid scope must be requested for this response_type")
	}
	if age := r.client.DefaultMaxAge; age != nil && *age != 0 {
		return invalidRequest("openid scope must be requested for clients with default_max_age")
	}
	if r.client.RequireAuthTime {
		return invalidRequest("openid scope must be requested for clients with require_auth_time")
	}
	for _, name := range openIDParams {
		if r.params.has(name) {
			return invalidRequest("openid scope must be requested when using the %s parameter", name)
		}
	}
	return nil
}

func invalidRedirect() *Error {
	err := protocolError("invalid_redirect_uri", "redirect_uri did not match any of the client's registered redirect_uris")
	err.NoRedirect = true
	return err
}

func (r *request) checkRedirect() error {
	if !r.client.AllowsRedirect(r.params.get("redirect_uri")) {
		return invalidRedirect()
	}
	r.redirectChecked = true
	return nil
}

// checkChallenge requires PKCE (RFC 7636) for every client.
func (r *request) checkChallenge() error {
	challenge, method := r.params.has("code_challenge"), r.params.has("code_challenge_method")
	switch {
	case challenge && !method:
		return invalidRequest("code_challenge_method must be provided")
	case method && r.params.get("code_challenge_method") != "S256":
		return invalidRequest("not supported value of code_challenge_method")
	case method && !challenge:
		return invalidRequest("code_challenge must be provided with code_challenge_method")
	case challenge:
		return checkVerifierFormat(r.params.get("code_challenge"), "code_challenge")
	case strings.Contains(r.params.get("response_type"), "code"):
		return invalidRequest("Authorization Server policy requires PKCE to be used for this request")
	}
	return nil
}

func (r *request) useResources() (err error) {
	if r.requested, err = r.targets(); err != nil {
		return err
	}
	// An authorization has to ask for something, or the user consents and is
	// refused. A client that names nothing it could get means the resource (RFC
	// 6749, section 3.3).
	for _, target := range r.requested {
		asked := r.params.scopes()
		if r.opened(target) && len(r.knownScopes()) == 0 && within(asked, strings.Fields(target.scope)) == "" {
			r.params["scope"] = strings.Join(append(asked, target.scope), " ")
		}
	}
	return nil
}

func (r *request) checkMaxAge() error {
	if !r.params.has("max_age") {
		return nil
	}
	age, err := strconv.ParseFloat(strings.TrimSpace(r.params.get("max_age")), 64)
	if err != nil || age < 0 || age != math.Trunc(age) || age > 1<<53-1 {
		return invalidRequest("invalid max_age parameter value")
	}
	if age == 0 {
		// It means the same, and works for a session of this very second, too.
		delete(r.params, "max_age")
		if prompts := r.prompts(); !slices.Contains(prompts, "login") {
			r.params["prompt"] = strings.Join(append(prompts, "login"), " ")
		}
	}
	return nil
}

func (r *request) checkHint() error {
	if !r.params.has("id_token_hint") {
		return nil
	}
	_, err := r.hint(r.params.get("id_token_hint"))
	return err
}

// hint returns the user of an ID token that this client got from any of our
// issuers. It may be expired.
func (r *request) hint(token string) (string, error) {
	invalid := func(detail string) error {
		err := invalidRequest("could not validate id_token_hint")
		err.Detail = detail
		return err
	}
	var claims struct {
		Issuer   string         `json:"iss"`
		Subject  *string        `json:"sub"`
		Audience store.Resource `json:"aud"`
	}
	failure := error(errors.New("no key matches the signature"))
	for _, rules := range r.rules.Issuers() {
		_, raw, err := rules.Keys.Verify(token)
		if err != nil {
			failure = err
			continue
		}
		if err := json.Unmarshal(raw, &claims); err != nil || claims.Subject == nil {
			return "", invalid("the claims are not those of an ID token")
		}
		if claims.Issuer == rules.Issuer && slices.Contains(claims.Audience, r.client.ID) {
			return *claims.Subject, nil
		}
		failure = errors.New("the token has another issuer or audience")
	}
	return "", invalid(failure.Error())
}

// useSessionAccount loads the user who is signed in.
func (r *request) useSessionAccount() error {
	if r.session.AccountID == "" {
		return nil
	}
	account, err := r.host.Account(r.r.Context(), r.session.AccountID)
	r.account = account
	return err
}

// newGrant returns a grant that allows nothing yet. It has no id until it is
// stored.
func (r *request) newGrant() (*store.Grant, error) {
	rules, err := r.rules.ForNewGrant(r.r.Context(), grantEntry(r.entry, r.deviceCode), r.client)
	if err != nil {
		return nil, err
	}
	return &store.Grant{AccountID: r.account.ID, ClientID: r.client.ID, Issuer: rules.Issuer}, nil
}

// useSessionGrant loads what the user has already allowed the client.
func (r *request) useSessionGrant() error {
	if r.account == nil {
		return nil
	}
	grant, err := r.earlierGrant()
	if err != nil {
		return err
	}
	if grant == nil {
		r.grant, err = r.newGrant()
		return err
	}
	if grant.AccountID != r.account.ID || grant.ClientID != r.client.ID {
		return &Error{
			Status: http.StatusInternalServerError, Code: "server_error", Description: "oops! something went wrong",
			Detail: "the grant belongs to another account or client",
		}
	}
	if grant, err = r.underPresentRules(grant); err != nil {
		return err
	}
	known := r.session.Client(r.client.ID)
	if known.SID == "" {
		known.SID = newID()
	}
	known.GrantID = grant.ID
	r.session.touched = true
	r.grant = grant
	return nil
}

// underPresentRules returns the grant, or a copy with the present rules when a
// new authorization may not use it. The earlier grant stays, because the tokens
// of the logins before depend on it.
func (r *request) underPresentRules(grant *store.Grant) (*store.Grant, error) {
	ctx := r.r.Context()
	ok, err := r.rules.MayContinue(ctx, grantEntry(r.entry, r.deviceCode), grant)
	if err != nil || ok {
		return grant, err
	}
	fresh, err := r.newGrant()
	if err != nil {
		return nil, err
	}
	fresh.Meta = meta("Grant", newID(), grantTTL)
	fresh.OpenID, fresh.Resources, fresh.Rejected, fresh.RAR = grant.OpenID, grant.Resources, grant.Rejected, grant.RAR
	return fresh, r.store.SaveGrant(ctx, fresh)
}

func (r *request) earlierGrant() (*store.Grant, error) {
	ctx := r.r.Context()
	if r.result != nil && r.result.Consent != nil && r.result.Consent.GrantID != "" {
		return r.store.Grant(ctx, r.result.Consent.GrantID)
	}
	if r.session.Authorizations != nil {
		// Node adds the client to the session here.
		r.session.Client(r.client.ID)
	}
	if id := r.session.GrantOf(r.client.ID); id != "" {
		// Reusing a grant skips the consent page, which would tell a user who has
		// lost access to the client.
		allowed, err := r.host.ClientAccess(ctx, r.client.ID, r.account.ID)
		if err != nil {
			return nil, err
		}
		if allowed {
			return r.store.Grant(ctx, id)
		}
	}
	if r.client.ID != ExtensionClientID {
		return nil, nil
	}
	// LobeHub's own browser extension needs no consent for the little it can do.
	grant, err := r.newGrant()
	if err != nil {
		return nil, err
	}
	grant.Meta = meta("Grant", newID(), grantTTL)
	grant.AddScope("openid", "profile", extensionScope)
	grant.AddResourceScope(extensionResource, extensionScope)
	return grant, r.store.SaveGrant(ctx, grant)
}

// allowedBefore tells whether the user has already allowed the client all that
// it asks for now. In LobeHub's domain the session remembers the grant. Here an
// earlier one counts, and the new authorization gets a grant of its own, so
// that one can be revoked without the other.
func (r *request) allowedBefore() (bool, error) {
	if !r.session.temporary || r.account == nil || r.result != nil && r.result.Consent != nil {
		return false, nil
	}
	// Whatever they allowed before, the user has to answer. The page still depends
	// on it when the client asks for the API.
	mustAnswer := slices.ContainsFunc(r.consentPrompt().Reasons, func(it string) bool { return !grantSettles(it) })
	if mustAnswer && !slices.ContainsFunc(r.requested, r.api) {
		return false, nil
	}
	ctx, fresh := r.r.Context(), r.grant
	defer func() { r.grant = fresh }()
	opened := false
	covered, err := r.store.HasGrant(ctx, r.account.ID, r.client.ID, func(it *store.Grant) bool {
		if it.Issuer != fresh.Issuer {
			return false
		}
		r.grant = it
		for id := range it.Resources {
			opened = opened || r.resources[id].Scope != ""
		}
		return !slices.ContainsFunc(r.consentPrompt().Reasons, grantSettles)
	})
	if err != nil || !covered {
		r.openedBefore = opened
		return false, err
	}
	if mustAnswer {
		return false, nil
	}
	allowed, err := r.host.ClientAccess(ctx, r.client.ID, r.account.ID)
	if err != nil || !allowed {
		return false, err
	}
	fresh.Meta = meta("Grant", newID(), grantTTL)
	fresh.AddScope(r.knownScopes()...)
	for _, target := range r.requested {
		fresh.AddResourceScope(target.id, r.scopesToAllow(target)...)
	}
	return true, r.store.SaveGrant(ctx, fresh)
}

// checkGranted refuses an authorization that would allow nothing.
func (r *request) checkGranted() error {
	denied := func(detail string) error {
		err := protocolError("access_denied", "")
		err.Detail = detail
		return err
	}
	if r.account == nil {
		return denied("authorization request resolved without requesting interactions but no account id was resolved")
	}
	asked := r.params.scopes()
	allowed := strings.Fields(within(r.grant.Scopes(), r.knownScopes()))
	any := len(allowed) > 0
	for _, target := range r.requested {
		any = any || granted(r.grant, target, asked) != ""
	}
	if !any {
		return denied("authorization request resolved without requesting interactions but no scope was granted")
	}
	if slices.Contains(asked, "openid") && !slices.Contains(allowed, "openid") {
		return denied("authorization request resolved without granting the openid scope")
	}
	return nil
}

// knownScopes are the requested scopes that this service knows itself. The
// others can belong to a resource.
func (r *request) knownScopes() []string {
	return strings.Fields(within(r.params.scopes(), r.scopes))
}

// resume goes on when the user has answered.
func (r *request) resume() error {
	r.noStore()
	done, err := r.takeAnswer("/auth/")
	if err != nil || done {
		return err
	}
	if err := r.useClient(); err != nil {
		return err
	}
	// The owner of the client can have changed it meanwhile.
	if err := r.checkRedirect(); err != nil {
		return err
	}
	if err := r.useResources(); err != nil {
		return err
	}
	return r.decide(r.respond)
}

// gone is the error for a browser that comes back twice at once. The device code
// belongs to the request that was faster.
func (r *request) gone() error {
	r.interaction, r.deviceCode = nil, nil
	return invalidRequest("interaction session not found")
}

// takeAnswer reads the interaction that this browser comes back from. It
// returns true when the request is already answered.
func (r *request) takeAnswer(path string) (bool, error) {
	ctx := r.r.Context()
	id := r.cookie(resumeCookie)
	if id == "" {
		return false, invalidRequest("authorization request has expired")
	}
	it, err := r.store.Interaction(ctx, id)
	if err != nil {
		return false, err
	}
	if it == nil || it.Direct == r.entry.Forwarded {
		return false, invalidRequest("interaction session not found")
	}
	if it.Direct {
		secret := r.r.URL.Query().Get(answerParam)
		if it.Secret == "" || subtle.ConstantTimeCompare([]byte(secret), []byte(it.Secret)) != 1 {
			return false, invalidRequest("the answer is from another browser")
		}
	}
	r.interaction = it
	if it.Session != nil && it.Session.UID != "" && it.Session.UID != r.session.UID {
		return false, invalidRequest("interaction session and authentication session mismatch")
	}
	result := it.Result
	if result == nil {
		result = &store.Result{}
	}
	if result.Login != nil && r.session.AccountID != "" && r.session.AccountID != result.Login.AccountID {
		// Another user has answered. The session of the first one ends, and then
		// the browser comes back here.
		if it.Session != nil && it.Session.UID != "" {
			it.Session.UID = ""
			if updated, err := r.store.UpdateInteraction(ctx, it, nil, r.signedIn); err != nil {
				return false, err
			} else if !updated {
				return false, r.gone()
			}
		}
		clientID, _ := it.Params["client_id"].(string)
		r.session.State = &store.FormState{
			Secret: newID(), ClientID: clientID, PostLogoutRedirectURI: r.base + path + r.r.PathValue("uid"),
		}
		r.session.touched = true
		r.postForm(r.base+"/session/end/confirm", []pair{{"xsrf", r.session.State.Secret}, {"logout", "yes"}})
		return true, nil
	}
	// Before the interaction is used up, so that the browser can come back when
	// this fails.
	if r.deviceCode, err = r.interactionCode(); err != nil {
		return false, err
	}
	if first, err := r.store.TakeInteraction(ctx, it.ID); err != nil {
		return false, err
	} else if !first {
		return false, r.gone()
	}
	r.params = r.storedParams(it.Params)
	r.clearCookie(resumeCookie, r.cookiePath()+path+it.ID)
	if result.Error != "" {
		return false, protocolError(result.Error, result.ErrorDescription)
	}
	if result.Login != nil {
		r.session.signIn(result.Login)
	}
	r.result = result
	if !r.session.fresh {
		r.session.renew()
	}
	return false, nil
}
