package provider

import (
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// openPrompt is what the user has to be asked before the authorization can go
// on.
type openPrompt struct {
	store.Prompt
	// refusal is the answer for a client that does not want the user to be asked.
	refusal *Error
}

func (p *openPrompt) add(reason, code, description string) {
	p.Reasons = append(p.Reasons, reason)
	if p.refusal == nil {
		p.refusal = protocolError(code, description)
	}
}

// pending tells whether a prompt that the client asked for is still open.
func (r *request) pending(prompt string) bool {
	if !slices.Contains(r.prompts(), prompt) {
		return false
	}
	return r.result == nil || prompt == "login" && r.result.Login == nil || prompt == "consent" && r.result.Consent == nil
}

// openPrompt returns the first question that is open, or nil. All reasons for
// it are kept, because the pages show them.
func (r *request) openPrompt() (*openPrompt, error) {
	login, err := r.loginPrompt()
	if err != nil || len(login.Reasons) > 0 {
		return login, err
	}
	if consent := r.consentPrompt(); len(consent.Reasons) > 0 {
		return consent, nil
	}
	return nil, nil
}

func (r *request) loginPrompt() (*openPrompt, error) {
	answered := r.result != nil && r.result.Login != nil
	it := &openPrompt{Prompt: store.Prompt{Name: "login", Details: map[string]any{}}}
	add := func(reason, description string) { it.add(reason, "login_required", description) }

	if r.pending("login") {
		add("login_prompt", "login prompt was not resolved")
	}
	// The user of the session can be gone. After an answer for such a user,
	// asking again would never end; checkGranted refuses it.
	if r.session.AccountID == "" || r.account == nil && !answered {
		add("no_session", "End-User authentication is required")
	}
	if r.params.has("max_age") {
		age, _ := strconv.ParseFloat(r.params.get("max_age"), 64)
		old := r.session.LoginTime == 0 || float64(now()-r.session.LoginTime) > age
		if r.session.AccountID == "" || old && !answered {
			add("max_age", "End-User authentication could not be obtained")
		}
	}
	if r.params.has("id_token_hint") && r.route == "authorization" {
		subject, err := r.hint(r.params.get("id_token_hint"))
		if err != nil {
			return nil, err
		}
		if subject != r.session.AccountID {
			add("id_token_hint", "id_token_hint and authenticated subject do not match")
		}
	}
	if (r.client.ID == ExtensionClientID || r.client.OwnSignIn || r.session.temporary) && !answered {
		add("web_session_login", "the web session decides who signs in")
	}
	for _, name := range []string{"max_age", "login_hint", "id_token_hint"} {
		if r.params.has(name) {
			it.Details[name] = r.params[name]
		}
	}
	return it, nil
}

// The reasons for a consent that a grant can settle.
const (
	scopesMissing         = "op_scopes_missing"
	resourceScopesMissing = "rs_scopes_missing"
)

func grantSettles(reason string) bool {
	return reason == scopesMissing || reason == resourceScopesMissing
}

// wholeAPI is the scope in a grant that allows all of LobeHub's API.
const wholeAPI = "read"

// api tells whether tokens for the target are for the API, limited to its scopes
// in them, if there are any.
func (r *request) api(target *resource) bool {
	it, known := r.resources[target.id]
	return known && it.Scope == ""
}

// opened tells whether a token for the target opens all of it, whichever scopes
// the client asks for: a resource with a scope of its own.
func (r *request) opened(target *resource) bool {
	return r.resources[target.id].Scope != ""
}

// scopesToAllow returns the scopes of a target that the user has to have
// allowed. Without the scopes that a client did not ask for, a token could open
// more than the user knows.
func (r *request) scopesToAllow(target *resource) []string {
	supported := strings.Fields(target.scope)
	if r.opened(target) {
		return supported
	}
	asked := strings.Fields(within(r.params.scopes(), supported))
	asksOpened := slices.ContainsFunc(r.requested, r.opened)
	named := len(r.grant.Resources) > 0 || asksOpened || r.openedBefore
	settled := slices.ContainsFunc(asked, func(it string) bool { return it == wholeAPI || slices.Contains(apiScopes, it) })
	if !r.api(target) || !named || settled {
		return asked
	}
	// A token for the API without any of its scopes opens all of it. A grant that
	// names no resource is of a login to the API, as all of them were once; any
	// other one has to name the API. A request that asks for nothing there is gets
	// refused, so the user must not agree to all of the API first.
	if len(asked) == 0 && !asksOpened && len(r.knownScopes()) == 0 {
		return nil
	}
	if len(asked) == 0 || r.grant.Resources[target.id] == "" {
		return append(asked, wholeAPI)
	}
	return asked
}

func (r *request) consentPrompt() *openPrompt {
	answered := r.result != nil && r.result.Consent != nil
	it := &openPrompt{Prompt: store.Prompt{Name: "consent", Details: map[string]any{}}}
	if r.grant == nil {
		return it
	}

	if r.pending("consent") {
		it.add("consent_prompt", "consent_required", "consent prompt was not resolved")
	}
	if r.client.Native() && r.params.get("response_type") != "none" && !answered {
		it.add("native_client_prompt", "interaction_required", "native clients require End-User interaction")
	}
	without := func(asked, allowed []string) []string {
		return slices.DeleteFunc(asked, func(scope string) bool { return slices.Contains(allowed, scope) })
	}
	if missing := without(r.knownScopes(), r.grant.Scopes()); len(missing) > 0 {
		it.add(scopesMissing, "consent_required", "requested scopes not granted")
		it.Details["missingOIDCScope"] = missing
	}
	missing := map[string][]string{}
	for _, target := range r.requested {
		if scopes := without(r.scopesToAllow(target), strings.Fields(r.grant.Resources[target.id])); len(scopes) > 0 {
			missing[target.id] = scopes
		}
	}
	if len(missing) > 0 {
		it.add(resourceScopesMissing, "consent_required", "requested scopes not granted")
		it.Details["missingResourceScopes"] = missing
	}
	// Nothing tells which program receives the code of a desktop app, so the
	// user has to confirm each one.
	if r.desktop() && !answered && (r.result == nil || r.result.Login == nil) {
		it.add("desktop_client_prompt", "interaction_required", "desktop clients require End-User interaction")
	}
	// Any program can take the name of a client that runs on the user's computer,
	// and not every document says that its client does.
	if r.client.Document && r.params.get("response_type") != "none" && !answered {
		it.add("url_client_prompt", "interaction_required", "clients identified by a URL require End-User interaction")
	}
	return it
}

func (r *request) desktop() bool {
	return r.client.ID == desktopClientID || r.client.ID == lobotClientID
}

// ask sends the user to the page for a question.
func (r *request) ask(open *openPrompt) error {
	if r.pending("none") {
		return open.refusal
	}
	path := "/auth/"
	if r.deviceCode != nil {
		path = "/device/"
	}
	it := &store.Interaction{
		Meta:           meta("Interaction", newID(), interactionTTL),
		Prompt:         open.Prompt,
		Params:         r.params,
		LastSubmission: r.result,
		CID:            newID(),
	}
	it.ReturnTo = r.base + path + it.ID
	if r.interaction != nil {
		it.CID = r.interaction.CID
		// Node writes the empty list, too.
		it.Trusted = json.RawMessage("[]")
	}
	if r.grant != nil {
		it.GrantID = r.grant.ID
	}
	if r.deviceCode != nil {
		it.DeviceCode = r.deviceCode.ID
		if r.deviceCode.Claim != "" {
			// Node drops fields that it does not know, but keeps this one.
			it.CID = r.deviceCode.Claim
		}
	}
	it.Direct, it.Host = !r.entry.Forwarded, r.entry.Host
	if r.session.temporary {
		if r.session.AccountID != "" {
			// Tells the main service when another user answers the next question.
			it.Session = &store.InteractionSession{AccountID: r.session.AccountID}
		}
	} else if r.session.AccountID != "" {
		it.Session = &store.InteractionSession{
			AccountID: r.session.AccountID, UID: r.session.UID, Cookie: r.session.ID, ACR: r.session.ACR, AMR: r.session.AMR,
		}
	}
	if err := r.store.SaveInteraction(r.r.Context(), it, r.signedIn); err != nil {
		return err
	}
	if !r.session.temporary {
		// It proves to the main service that this browser asks. On another domain
		// it would not get there.
		r.setCookie(interactionCookie, it.ID, "/")
	}
	r.setCookie(resumeCookie, it.ID, r.cookiePath()+path+it.ID)
	return r.redirect(http.StatusSeeOther, r.pageFor(it))
}

// cookiePath is the path of the endpoints.
func (r *request) cookiePath() string {
	parsed, err := url.Parse(r.base)
	if err != nil {
		return ""
	}
	return parsed.Path
}

// pageFor returns the page that asks the user.
func (r *request) pageFor(it *store.Interaction) string {
	page := "/oauth/consent/"
	var query []pair
	switch {
	case r.client.ID == ExtensionClientID && it.Prompt.Name == "login":
		page = "/oidc/extension-sign-in/"
	case r.client.OwnSignIn:
		page = "/oidc/app-sign-in/"
		if r.session.temporary {
			// Somebody who is signed out goes to the client's own sign-in page first,
			// and LobeHub has not seen the authorization that names the client.
			for _, name := range []string{"client_id", "state"} {
				if value := r.params.get(name); value != "" {
					query = append(query, pair{name, value})
				}
			}
		}
	case r.session.temporary && it.Prompt.Name == "login":
		// LobeHub knows who is signed in, so there is nothing to ask, unless the
		// client wants to be sure that the user is there, or names the user: it may
		// be another one. A program on the user's computer or phone cannot be told
		// apart from another one that pretends to be it, so there the user confirms.
		// A client with a document always asks for a consent next, which does that.
		page = "/oidc/session-sign-in/"
		if r.wantsLoginTime() || r.params.has("id_token_hint") || r.desktop() || r.client.Native() && !r.client.Document {
			page = "/oidc/confirm-sign-in/"
		}
	}
	page = r.site() + page + it.ID
	if locale := pageLocale(r.params.get("ui_locales")); locale != "" {
		query = append(query, pair{"hl", locale})
	}
	if len(query) > 0 {
		page += "?" + encode(query)
	}
	return page
}

// expiresWithSession tells whether tokens end when the user signs out of the
// browser: a client that did not ask for more only acts while the user is there.
func (r *request) expiresWithSession(scopes []string) bool {
	return !r.session.temporary && !slices.Contains(scopes, "offline_access") && r.client.ID != ExtensionClientID
}

// grantedScopes returns everything the grant allows of what was asked for.
func (r *request) grantedScopes() []string {
	asked := r.params.scopes()
	out := strings.Fields(within(r.grant.Scopes(), asked))
	for _, target := range r.requested {
		for _, scope := range strings.Fields(granted(r.grant, target, asked)) {
			if !slices.Contains(out, scope) {
				out = append(out, scope)
			}
		}
	}
	return out
}

func (r *request) targetIDs() store.Resource {
	var out store.Resource
	for _, target := range r.requested {
		out = append(out, target.id)
	}
	return out
}
