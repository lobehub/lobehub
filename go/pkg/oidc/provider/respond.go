package provider

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// wantsLoginTime tells whether the client learns when the user signed in.
func (r *request) wantsLoginTime() bool {
	return r.params.has("max_age") || r.client.RequireAuthTime || slices.Contains(r.prompts(), "login")
}

// claimsRequest is what the client wants in the ID token, as Node stores it.
func (r *request) claimsRequest() json.RawMessage {
	claims := map[string]any{}
	if r.wantsLoginTime() {
		claims["auth_time"] = map[string]bool{"essential": true}
	}
	if r.params.has("acr_values") {
		claims["acr"] = map[string][]string{"values": strings.Split(r.params.get("acr_values"), " ")}
	}
	if len(claims) == 0 {
		return nil
	}
	raw, _ := json.Marshal(map[string]any{"id_token": claims}) // plain values
	return raw
}

// respond sends the browser back to the client.
func (r *request) respond() error {
	source := &store.Token{
		Meta:                meta(store.AuthorizationCode, newID(), shortTTL),
		AccountID:           r.session.AccountID,
		ACR:                 r.session.ACR,
		AMR:                 r.session.AMR,
		AuthTime:            r.session.LoginTime,
		Claims:              r.claimsRequest(),
		ClientID:            r.client.ID,
		CodeChallenge:       r.params.get("code_challenge"),
		CodeChallengeMethod: r.params.get("code_challenge_method"),
		CodeKeyThumbprint:   r.params.get("dpop_jkt"),
		GrantID:             r.grant.ID,
		Nonce:               r.params.get("nonce"),
		RedirectURI:         r.params.get("redirect_uri"),
		Resource:            r.targetIDs(),
		SessionUID:          r.session.UID,
	}
	scopes := r.grantedScopes()
	source.Scope = pointer(strings.Join(scopes, " "))
	kinds := strings.Split(r.params.get("response_type"), " ")

	var out []pair
	if slices.Contains(kinds, "code") {
		if source.ExpiresWithSession = r.expiresWithSession(scopes); !source.ExpiresWithSession {
			r.session.Client(r.client.ID).PersistsLogout = true
			r.session.touched = true
		}
		r.needsSession = source.ExpiresWithSession
		if err := r.store.SaveToken(r.r.Context(), source, r.signedIn); err != nil {
			return err
		}
		out = append(out, pair{"code", source.ID})
	}
	idToken := slices.Contains(kinds, "id_token")
	if idToken {
		var extra []pair
		if len(out) > 0 {
			sum := sha256.Sum256([]byte(source.ID))
			extra = append(extra, pair{"c_hash", base64.RawURLEncoding.EncodeToString(sum[:len(sum)/2])})
		}
		token, err := r.idToken(source, r.params.scopes(), extra...)
		if err != nil {
			return err
		}
		out = append(out, pair{"id_token", token})
	}
	if r.params.has("state") {
		out = append(out, pair{"state", r.params.get("state")})
	}
	if !idToken {
		rules, err := r.currentRules()
		if err != nil {
			return err
		}
		out = append(out, pair{"iss", rules.Issuer})
	}
	return r.sendBack(r.responseMode(), r.params.get("redirect_uri"), out)
}

func (r *request) sendBack(mode, address string, pairs []pair) error {
	if mode == "form_post" {
		r.postForm(address, pairs)
		return nil
	}
	to, err := withParams(address, pairs, mode == "fragment")
	if err != nil {
		return err
	}
	return r.redirect(http.StatusSeeOther, to)
}

var htmlEscapes = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;")

// postForm answers with a page that sends a form at once.
func (r *request) postForm(action string, pairs []pair) {
	var inputs []string
	status := http.StatusOK
	for _, it := range pairs {
		if it.name == "error" {
			status = http.StatusBadRequest
		}
		inputs = append(inputs, `<input type="hidden" name="`+it.name+`" value="`+htmlEscapes.Replace(it.value)+`"/>`)
	}
	_ = r.html(status, `<!DOCTYPE html>
<html>
<head>
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>Submitting Callback</title>
  <script>
    document.addEventListener('DOMContentLoaded', function () { document.forms[0].submit() });
  </script>
</head>
<body>
  <form method="post" action="`+htmlEscapes.Replace(action)+`">
    `+strings.Join(inputs, "\n")+`
    <noscript>
      Your browser does not support JavaScript or you've disabled it.<br/>
      <button autofocus type="submit">Continue</button>
    </noscript>
  </form>
</body>
</html>`)
}

// authorizationError tells the client about an error, or the user when the
// address of the client cannot be trusted.
func (r *request) authorizationError(answer *Error) {
	params := r.params
	if params == nil {
		params = pick(query(r.r.URL.RawQuery), r.allowedParams()...)
	}
	if id := params.get("client_id"); r.client == nil && id != "" && !r.unknownClient {
		r.client, _ = r.Client(r.r.Context(), id)
	}
	if !answer.NoRedirect && r.client != nil && !r.redirectChecked {
		if params.get("redirect_uri") == "" && len(r.client.RedirectURIs) == 1 {
			params["redirect_uri"] = r.client.RedirectURIs[0]
		} else if uri := params.get("redirect_uri"); uri != "" && !r.client.AllowsRedirect(uri) {
			answer = invalidRedirect()
		}
	}
	address := params.get("redirect_uri")
	if r.client == nil || params.get("client_id") == "" || address == "" || answer.NoRedirect {
		r.showError(answer)
		return
	}
	pairs := []pair{{"error", answer.Code}}
	for _, it := range []pair{
		{"error_description", answer.Description}, {"scope", answer.Scope}, {"state", params.get("state")}, {"iss", r.issuer()},
	} {
		if it.value != "" {
			pairs = append(pairs, it)
		}
	}
	mode := params.get("response_mode")
	if !slices.Contains(responseModes, mode) {
		mode = defaultMode(params.get("response_type"))
	}
	if err := r.sendBack(mode, address, pairs); err != nil {
		r.showError(answer)
	}
}
