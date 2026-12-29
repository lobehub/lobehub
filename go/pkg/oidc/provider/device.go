package provider

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// A device without a browser shows a user code. The user types it in on
// another device and answers there (RFC 8628). LobeHub shows the pages, and
// they submit their forms to the endpoints here.

const (
	devicePage    = "/oauth/device"
	userCodeChars = "BCDFGHJKLMNPQRSTVWXZ"
)

// askAgain is an error that the user can correct on the page for the code.
func askAgain(message, userCode string) *Error {
	return &Error{Status: http.StatusOK, Code: message, UserCode: userCode, AskAgain: true}
}

func newUserCode() string {
	var out strings.Builder
	for _, it := range randomBelow(len(userCodeChars), 8) {
		if out.Len() == 4 {
			out.WriteByte('-')
		}
		out.WriteByte(userCodeChars[it])
	}
	return out.String()
}

// normalizeUserCode removes what people add to a code. It is stored like this.
func normalizeUserCode(code string) string {
	return strings.Map(func(c rune) rune {
		switch {
		case c >= 'a' && c <= 'z':
			return c - 'a' + 'A'
		case c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '_':
			return c
		}
		return -1
	}, code)
}

// maskUserCode writes a normalized code like the device shows it.
func maskUserCode(code string) string {
	if len(code) <= 4 {
		return code + "-"
	}
	return code[:4] + "-" + code[4:min(len(code), 8)]
}

// authorizeDevice starts an authorization for a device.
func (r *request) authorizeDevice() error {
	r.noStore()
	values, err := form(r.r)
	if err != nil {
		return err
	}
	r.params = pick(values, clientAuthParams...)
	if err := r.authenticate(); err != nil {
		return err
	}
	r.params = pick(values, commonParams...)
	r.params["client_id"] = r.client.ID
	if err := r.single(); err != nil {
		return err
	}
	if err := r.refuseUnsupported(); err != nil {
		return err
	}
	if !r.client.AllowsGrant(clients.GrantDeviceCode) {
		return invalidRequest("%s is not allowed for this client", clients.GrantDeviceCode)
	}
	for _, check := range []func() error{
		r.refuseRegistration, r.useDefaults, r.checkScope, r.checkOpenID, r.useResources, r.checkMaxAge, r.checkHint,
	} {
		if err := check(); err != nil {
			return err
		}
	}

	userCode := newUserCode()
	info, err := json.Marshal(map[string]string{"ip": r.clientAddress(), "ua": r.r.UserAgent()})
	if err != nil {
		return err
	}
	code := &store.Token{
		Meta:       meta(store.DeviceCode, newID(), shortTTL),
		ClientID:   r.client.ID,
		DeviceInfo: info,
		Params:     r.params,
		UserCode:   pointer(normalizeUserCode(userCode)),
	}
	// The user answers in LobeHub, wherever the device asked.
	page := r.forwardedBase() + "/device"
	code.Direct, code.Host = !r.entry.Forwarded, r.entry.Host
	if err := r.store.SaveToken(r.r.Context(), code, r.signedIn); err != nil {
		return err
	}
	r.stamp(r.r.Context(), code.ClientID)
	return r.json(http.StatusOK, map[string]any{
		"device_code":               code.ID,
		"user_code":                 userCode,
		"verification_uri":          page,
		"verification_uri_complete": page + "?" + encode([]pair{{"user_code", userCode}}),
		"expires_in":                code.Expires - code.IssuedAt,
	})
}

func (r *request) clientAddress() string {
	first, _, _ := strings.Cut(r.r.Header.Get("X-Forwarded-For"), ",")
	if first = strings.TrimSpace(first); first != "" {
		return first
	}
	if r.entry.Forwarded {
		// Only the main service is on the other side.
		return "127.0.0.1"
	}
	host, _, err := net.SplitHostPort(r.r.RemoteAddr)
	if err != nil {
		return r.r.RemoteAddr
	}
	return host
}

// saveAnswer saves a code that nobody has answered yet. typed is the code when
// the user has just entered it, and "" when the browser goes on.
func (r *request) saveAnswer(code *store.Token, typed string) error {
	saved, err := r.store.AnswerDeviceCode(r.r.Context(), code, typed == "")
	if err != nil {
		return err
	}
	if !saved {
		return askAgain("code has already been used", typed)
	}
	r.stamp(r.r.Context(), code.ClientID)
	return nil
}

// enterCode sends the user to the page for the code. A link can bring the code
// with it.
func (r *request) enterCode() error {
	r.params = pick(query(r.r.URL.RawQuery), "user_code")
	secret := r.session.protect()
	if r.params.has("user_code") {
		r.postForm(r.base+"/device", []pair{{"xsrf", secret}, {"user_code", strings.Join(r.params.list("user_code"), ",")}})
		return nil
	}
	return r.redirect(http.StatusFound, r.site()+devicePage+"?"+encode([]pair{{"xsrf", secret}}))
}

// verifyCode takes the form with the code, and then the one that confirms it.
func (r *request) verifyCode() error {
	values, err := form(r.r)
	if err != nil {
		return err
	}
	names := []string{"xsrf", "user_code", "confirm", "abort"}
	r.params = pick(values, names...)
	if err := r.params.repeated(names); err != nil {
		return err
	}
	if err := r.session.checkForm(r.params.get("xsrf"), "could not find device form details"); err != nil {
		return err
	}
	typed := r.params.get("user_code")
	if typed == "" {
		return askAgain("no code submitted", "")
	}
	ctx, normalized := r.r.Context(), normalizeUserCode(typed)
	code, err := r.store.DeviceCodeByUserCode(ctx, normalized)
	if err != nil {
		return err
	}
	if code == nil || normalized == "" {
		return askAgain("the code was not found", typed)
	}
	if code.Error != "" || code.AccountID != "" || code.InFlight != nil && *code.InFlight {
		return askAgain("code has already been used", typed)
	}

	if r.params.has("abort") {
		code.Error, code.ErrorDescription = "access_denied", "End-User aborted interaction"
		if err := r.saveAnswer(code, typed); err != nil {
			return err
		}
		return aborted()
	}
	if !r.params.has("confirm") {
		client, err := r.Client(ctx, code.ClientID)
		if err != nil {
			return err
		}
		if client == nil {
			return unknownClient()
		}
		name := client.Name
		if name == "" {
			name = client.ID
		}
		return r.redirect(http.StatusFound, r.site()+devicePage+"/confirm?"+encode([]pair{
			{"xsrf", r.session.State.Secret}, {"user_code", maskUserCode(normalized)}, {"client_name", name}, {"client_id", client.ID},
		}))
	}

	code.InFlight, code.Claim = pointer(true), newID()
	if err := r.saveAnswer(code, typed); err != nil {
		if answer := (*Error)(nil); errors.As(err, &answer) {
			return err
		}
		// It may have been saved, although the answer of the database is lost.
		return errors.Join(err, r.releaseCode(code))
	}
	r.session.State, r.session.touched = nil, true
	r.noStore()
	r.deviceCode = code
	r.params = r.storedParams(code.Params)
	return r.decideCode()
}

func aborted() *Error { return askAgain("the interaction was aborted", "") }

// resumeCode goes on after the user has answered a question.
func (r *request) resumeCode() error {
	r.noStore()
	done, err := r.takeAnswer("/device/")
	if err != nil {
		return r.endCode(err)
	}
	if done {
		return nil
	}
	switch code := r.deviceCode; {
	case code == nil:
		return askAgain("the code was not found", "")
	case code.Error != "" || code.AccountID != "":
		return askAgain("code has already been used", "")
	}
	return r.decideCode()
}

// interactionCode returns the code that the user is answering for, or nil when
// another browser has claimed it since the question. Node claims a code without
// saying so.
func (r *request) interactionCode() (*store.Token, error) {
	if r.interaction == nil || r.interaction.DeviceCode == "" {
		return nil, nil
	}
	code, err := r.store.Token(r.r.Context(), store.DeviceCode, r.interaction.DeviceCode)
	if err != nil || code == nil || code.Claim != "" && code.Claim != r.interaction.CID {
		return nil, err
	}
	return code, nil
}

func (r *request) decideCode() error {
	err := r.useClient()
	if err == nil {
		err = r.useResources()
	}
	if err == nil {
		err = r.decide(r.approveCode)
	}
	return r.endCode(err)
}

// endCode tells the device about an error that the user cannot correct.
func (r *request) endCode(err error) error {
	if err == nil {
		return nil
	}
	code := r.deviceCode
	if code == nil {
		found, failed := r.interactionCode()
		if failed != nil {
			return errors.Join(failed, err)
		}
		code = found
	}
	if code == nil {
		return err
	}
	var answer *Error
	if !errors.As(err, &answer) {
		// The service could not answer.
		return errors.Join(err, r.releaseCode(code))
	}
	refused := *code
	refused.Error, refused.ErrorDescription = answer.Code, answer.Description
	if err := r.saveAnswer(&refused, ""); err != nil {
		return errors.Join(err, r.releaseCode(code))
	}
	if answer.Code == "access_denied" {
		return aborted()
	}
	return err
}

// releaseCode lets the user submit a code again that this browser has claimed.
// It leaves a code with an answer, or of another browser, as it is. The request may be over: a browser
// that goes away is one reason to need this.
func (r *request) releaseCode(code *store.Token) error {
	if code == nil || code.InFlight == nil || !*code.InFlight {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.r.Context()), 5*time.Second)
	defer cancel()
	code.InFlight = pointer(false)
	_, err := r.store.AnswerDeviceCode(ctx, code, true)
	return err
}

// approveCode lets the device fetch its tokens.
func (r *request) approveCode() error {
	// A copy: endCode needs the code as it was when this cannot be saved.
	code, scopes := *r.deviceCode, r.grantedScopes()
	code.AccountID = r.session.AccountID
	code.ACR, code.AMR = r.session.ACR, r.session.AMR
	code.AuthTime = r.session.LoginTime
	code.Claims = r.claimsRequest()
	code.GrantID = r.grant.ID
	code.Scope = pointer(strings.Join(scopes, " "))
	code.SessionUID = r.session.UID
	code.Resource = r.targetIDs()
	if code.ExpiresWithSession = r.expiresWithSession(scopes); !code.ExpiresWithSession {
		r.session.Client(r.client.ID).PersistsLogout = true
		r.session.touched = true
	}
	r.needsSession = code.ExpiresWithSession
	// Before the device can fetch tokens that depend on the session.
	if err := r.saveSession(true); err != nil {
		return err
	}
	if err := r.saveAnswer(&code, ""); err != nil {
		return err
	}
	return r.redirect(http.StatusFound, r.site()+devicePage+"/success")
}

// codeError shows an error on the page for the code, with a new form.
func (r *request) codeError(answer *Error) {
	if r.session == nil {
		r.plainError(answer)
		return
	}
	created := r.session.fresh
	secret := r.session.protect()
	if err := r.saveSession(created); err != nil {
		failure := answerOf(err)
		r.log(endpoint{name: r.route}, failure, err)
		r.plainError(failure)
		return
	}
	pairs := []pair{{"xsrf", secret}, {"error", answer.Code}}
	if answer.UserCode != "" {
		pairs = append(pairs, pair{"user_code", answer.UserCode})
	}
	_ = r.redirect(http.StatusFound, r.site()+devicePage+"?"+encode(pairs))
}

// grantEntry is how the client reached the service. The user always answers in
// LobeHub, while the device can ask on another domain or on the service's own.
func grantEntry(entry business.Entry, code *store.Token) business.Entry {
	if code != nil && code.Host != "" {
		return business.Entry{Forwarded: !code.Direct, Host: code.Host}
	}
	return entry
}

// interactionEntry is grantEntry for an answer.
func (p *Provider) interactionEntry(ctx context.Context, it *store.Interaction) (business.Entry, error) {
	entry := business.Entry{Forwarded: !it.Direct, Host: it.Host}
	if it.DeviceCode == "" {
		return entry, nil
	}
	code, err := p.store.Token(ctx, store.DeviceCode, it.DeviceCode)
	return grantEntry(entry, code), err
}
