package provider

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// startLogout asks the user whether to sign out, for a client that sent them
// here (OpenID Connect RP-Initiated Logout).
func (r *request) startLogout() error {
	r.noStore()
	names := []string{"id_token_hint", "post_logout_redirect_uri", "state", "ui_locales", "client_id", "logout_hint"}
	r.params = pick(query(r.r.URL.RawQuery), names...)
	if err := r.params.repeated(names); err != nil {
		return err
	}
	if err := r.useLogoutClient(); err != nil {
		return err
	}
	address := r.params.get("post_logout_redirect_uri")
	switch {
	case r.client == nil:
		address = ""
	case address != "" && !slices.Contains(r.client.PostLogoutRedirectURIs, address):
		return invalidRequest("post_logout_redirect_uri not registered")
	}
	form := &store.FormState{PostLogoutRedirectURI: address}
	if r.client != nil {
		form.ClientID = r.client.ID
	}
	if r.params.has("state") {
		form.State = pointer(r.params.get("state"))
	}
	if r.session.temporary {
		// Nobody is signed in on the service's own domain.
		return r.afterLogout(form, true)
	}

	secret := r.session.protect()
	form.Secret = secret
	r.session.State = form
	action := r.base + "/session/end/confirm"
	if r.session.AccountID == "" {
		r.postForm(action, []pair{{"xsrf", secret}, {"logout", "yes"}})
		return nil
	}
	return r.html(http.StatusOK, logoutPage(r.domain(), action, secret))
}

// useLogoutClient finds the client by its ID token or by its id.
func (r *request) useLogoutClient() error {
	hint, id := r.params.get("id_token_hint"), r.params.get("client_id")
	if hint == "" && id == "" {
		return nil
	}
	missing := "client is invalid"
	if hint != "" {
		audience, err := audienceOf(hint)
		if err != nil {
			return invalidRequest("could not decode id_token_hint")
		}
		if id != "" && id != audience {
			return invalidRequest("client_id does not match the provided id_token_hint")
		}
		id, missing = audience, "unrecognized id_token_hint audience"
	}
	client, err := r.Client(r.r.Context(), id)
	if err != nil {
		return err
	}
	if client == nil {
		err := unknownClient()
		err.Description = missing
		return err
	}
	if err := r.identified(client); err != nil || hint == "" {
		return err
	}
	_, err = r.hint(hint)
	return err
}

func audienceOf(token string) (string, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "", errors.New("not a JWT")
	}
	var header map[string]any
	var claims struct {
		Audience store.Resource `json:"aud"`
	}
	for i, to := range []any{&header, &claims} {
		raw, err := base64.RawURLEncoding.DecodeString(parts[i])
		if err != nil {
			return "", err
		}
		if err := json.Unmarshal(raw, to); err != nil {
			return "", err
		}
	}
	return strings.Join(claims.Audience, ","), nil
}

// confirmLogout takes the answer of the user.
func (r *request) confirmLogout() error {
	r.noStore()
	values, err := form(r.r)
	if err != nil {
		return err
	}
	r.params = pick(values, "xsrf", "logout")
	if err := r.params.repeated([]string{"xsrf", "logout"}); err != nil {
		return err
	}
	if err := r.session.checkForm(r.params.get("xsrf"), "could not find logout details"); err != nil {
		return err
	}
	state, all := r.session.State, r.params.has("logout")
	if all {
		for id := range r.session.Authorizations {
			if err := r.leaveClient(id); err != nil {
				return err
			}
		}
		if err := r.endSession(); err != nil {
			return err
		}
	} else if state.ClientID != "" {
		if err := r.leaveClient(state.ClientID); err != nil {
			return err
		}
		r.session.State = nil
		delete(r.session.Authorizations, state.ClientID)
		r.session.renew()
	}
	return r.afterLogout(state, all)
}

// leaveClient ends what a client may do only while the user is signed in.
func (r *request) leaveClient(id string) error {
	known := r.session.Authorizations[id]
	if known == nil || known.GrantID == "" || known.PersistsLogout {
		return nil
	}
	return r.revokeGrant(known.GrantID, id)
}

func (r *request) revokeGrant(grant, client string) error {
	if err := r.store.RevokeGrant(r.r.Context(), grant); err != nil {
		return err
	}
	slog.WarnContext(r.r.Context(), "grant revoked", "route", r.route, "clientId", client, "grant", grant[:min(len(grant), 8)])
	return nil
}

func (r *request) afterLogout(state *store.FormState, all bool) error {
	address, pairs := state.PostLogoutRedirectURI, []pair(nil)
	switch {
	case address != "" && state.State != nil:
		pairs = append(pairs, pair{"state", *state.State})
	case address == "":
		address = r.base + "/session/end/success"
		if !all && state.ClientID != "" {
			pairs = append(pairs, pair{"client_id", state.ClientID})
		}
	}
	to, err := withParams(address, pairs, false)
	if err != nil {
		return err
	}
	return r.redirect(http.StatusSeeOther, to)
}

// loggedOut is the page after signing out, when no client wants the user back.
func (r *request) loggedOut() error {
	r.noStore()
	r.params = pick(query(r.r.URL.RawQuery), "client_id")
	display := ""
	if r.params.has("client_id") {
		client, err := r.Client(r.r.Context(), strings.Join(r.params.list("client_id"), ","))
		if err != nil {
			return err
		}
		if client == nil {
			return unknownClient()
		}
		if display = client.Name; display == "" {
			display = client.ID
		}
		display = "with " + htmlEscapes.Replace(display)
	}
	return r.html(http.StatusOK, loggedOutPage(display))
}

// domain is the domain of the endpoints.
func (r *request) domain() string {
	parsed, err := url.Parse(r.base)
	if err != nil {
		return ""
	}
	return parsed.Host
}

func logoutPage(host, action, secret string) string {
	return page("Logout Request", `button,h1{text-align:center}h1{font-weight:100;font-size:1.3em}body{font-family:Roboto,sans-serif;margin-top:25px;margin-bottom:25px}.container{padding:0 40px 10px;width:274px;background-color:#F7F7F7;margin:0 auto 10px;border-radius:2px;box-shadow:0 2px 2px rgba(0,0,0,.3);overflow:hidden}button{font-size:14px;font-family:Arial,sans-serif;font-weight:700;height:36px;padding:0 8px;width:100%;display:block;margin-bottom:10px;position:relative;border:0;color:#fff;text-shadow:0 1px rgba(0,0,0,.1);background-color:#4d90fe;cursor:pointer}button:hover{border:0;text-shadow:0 1px rgba(0,0,0,.3);background-color:#357ae8}`,
		`<h1>Do you want to sign-out from `+htmlEscapes.Replace(host)+`?</h1>
        <form id="op.logoutForm" method="post" action="`+action+`"><input type="hidden" name="xsrf" value="`+secret+`"/></form>
        <button autofocus type="submit" form="op.logoutForm" value="yes" name="logout">Yes, sign me out</button>
        <button type="submit" form="op.logoutForm">No, stay signed in</button>`)
}

func loggedOutPage(display string) string {
	return page("Sign-out Success", `h1,h1+p{font-weight:100;text-align:center}body{font-family:Roboto,sans-serif;margin-top:25px;margin-bottom:25px}.container{padding:0 40px 10px;width:274px;background-color:#F7F7F7;margin:0 auto 10px;border-radius:2px;box-shadow:0 2px 2px rgba(0,0,0,.3);overflow:hidden}h1{font-size:2.3em}`,
		`<h1>Sign-out Success</h1>
        <p>Your sign-out `+display+` was successful.</p>`)
}

func page(title, style, content string) string {
	return `<!DOCTYPE html>
    <html>
    <head>
      <meta http-equiv="X-UA-Compatible" content="IE=edge">
      <meta charset="utf-8">
      <title>` + title + `</title>
      <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
      <style>
        @import url(https://fonts.googleapis.com/css?family=Roboto:400,100);` + style + `
      </style>
    </head>
    <body>
      <div class="container">
        ` + content + `
      </div>
    </body>
    </html>`
}
