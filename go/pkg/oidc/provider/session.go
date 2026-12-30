package provider

import (
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

const (
	sessionCookie     = "_session"
	interactionCookie = "_interaction"
	resumeCookie      = "_interaction_resume"
)

// browserSession is the session of the browser that sent the request.
type browserSession struct {
	*store.Session
	// fresh is set when the browser had no session. It is only stored once there
	// is something to remember.
	fresh   bool
	touched bool
	// saved is set when this request has stored the session.
	saved bool
	ended bool
	// stored is the id that the session has in the database.
	stored string
	// temporary is set on the service's own domain. Who is signed in is known in
	// LobeHub, so nothing is remembered here.
	temporary bool
}

func newSession() *store.Session {
	return &store.Session{Meta: meta("Session", newID(), sessionTTL), UID: newID()}
}

// signIn puts the account of an answer into the session.
func (s *browserSession) signIn(login *store.LoginResult) {
	s.AccountID, s.LoginTime = login.AccountID, login.Time
	if s.LoginTime == 0 {
		s.LoginTime = now()
	}
	s.Transient = login.Remember != nil && !*login.Remember
	s.ACR, s.AMR = "", nil
	s.touched = true
}

// renew gives the session another id, so that an id from before the sign-in is
// worthless.
func (s *browserSession) renew() {
	s.ID = newID()
	s.touched = true
}

// protect creates the secret of a form.
func (s *browserSession) protect() string {
	s.State = &store.FormState{Secret: randomHex(24)}
	s.touched = true
	return s.State.Secret
}

// checkForm compares the secret that came back with a form.
func (s *browserSession) checkForm(secret, missing string) error {
	if s.State == nil {
		return invalidRequest("%s", missing)
	}
	if subtle.ConstantTimeCompare([]byte(s.State.Secret), []byte(secret)) != 1 {
		return invalidRequest("xsrf token invalid")
	}
	return nil
}

// withSession loads the session before an endpoint and stores it afterwards.
func withSession(next func(*request) error) func(*request) error {
	return func(r *request) error {
		if err := r.openSession(); err != nil {
			return err
		}
		err := next(r)
		if failed := r.closeSession(); failed != nil {
			return errors.Join(failed, r.releaseCode(r.deviceCode))
		}
		return err
	}
}

func (r *request) openSession() error {
	if !r.entry.Forwarded {
		r.session = &browserSession{Session: newSession(), fresh: true, temporary: true}
		return nil
	}
	id := r.cookie(sessionCookie)
	if id == "" {
		r.session = &browserSession{Session: newSession(), fresh: true}
		return nil
	}
	found, err := r.store.Session(r.r.Context(), id)
	if err != nil {
		return err
	}
	if found == nil {
		// The browser believes that it has a session, so it gets one.
		r.session = &browserSession{Session: newSession()}
		return nil
	}
	r.session = &browserSession{Session: found, stored: found.ID}
	return nil
}

func (r *request) closeSession() error {
	s := r.session
	if s.temporary || s.ended || (s.fresh || s.saved) && !s.touched {
		return nil
	}
	return r.saveSession(true)
}

// saveSession stores the session. The browser keeps its cookie without cookie.
func (r *request) saveSession(cookie bool) error {
	s, ctx := r.session, r.r.Context()
	if s.AccountID == "" && r.signedIn == "" {
		// Every session belongs to a user. The main service signs a browser in
		// before it passes a request on, so this is not from a page of LobeHub.
		return invalidRequest("nobody is signed in")
	}
	s.Expires = now() + int64(sessionTTL/time.Second)
	saved, err := r.store.SaveSession(ctx, s.Session, s.stored, r.signedIn)
	if err != nil {
		return err
	}
	if !saved {
		// Another tab has signed out, or in. The browser has the cookie from there.
		if r.needsSession {
			return errors.New("the session has ended or changed during the request")
		}
		return nil
	}
	s.stored, s.saved, s.fresh, s.touched = s.ID, true, false, false
	if !cookie {
		return nil
	}
	expires := ""
	if !s.Transient {
		expires = "; expires=" + time.Unix(s.Expires, 0).UTC().Format(http.TimeFormat)
	}
	r.setSigned(sessionCookie, s.ID, "; path=/", expires)
	return nil
}

// endSession forgets the session with its cookie.
func (r *request) endSession() error {
	if err := r.store.DeleteSession(r.r.Context(), r.session.ID); err != nil {
		return err
	}
	r.session.ended = true
	r.clearCookie(sessionCookie, "/")
	return nil
}

// cookie returns the value of a signed cookie, or "".
func (r *request) cookie(name string) string {
	value, signature := r.rawCookie(name), r.rawCookie(name+".sig")
	if value == "" || signature == "" {
		return ""
	}
	switch key := r.config.Cookies.Index(name, value, signature); {
	case key < 0:
		r.addCookie(name+".sig=", "; path=/; expires="+past, "")
		return ""
	case key > 0:
		// The signature moves to the current key.
		r.addCookie(name+".sig="+r.config.Cookies.Sign(name, value), "; path=/", "")
	}
	return value
}

func (r *request) rawCookie(name string) string {
	header := strings.Join(r.r.Header.Values("Cookie"), "; ")
	for part := range strings.SplitSeq(header, ";") {
		if value, ok := strings.CutPrefix(strings.TrimLeft(part, " "), name+"="); ok {
			if strings.HasPrefix(value, `"`) && len(value) > 1 {
				value = value[1 : len(value)-1]
			}
			return value
		}
	}
	return ""
}

const past = "Thu, 01 Jan 1970 00:00:00 GMT"

func (r *request) addCookie(pair, attributes, end string) {
	if strings.HasPrefix(r.base, "https:") {
		attributes += "; secure"
	}
	r.w.Header().Add("Set-Cookie", pair+attributes+"; httponly"+end)
}

func (r *request) setSigned(name, value, attributes, end string) {
	attributes += "; samesite=lax"
	r.addCookie(name+"="+value, attributes, end)
	r.addCookie(name+".sig="+r.config.Cookies.Sign(name, value), attributes, end)
}

// setCookie stores a signed cookie for the time of an interaction.
func (r *request) setCookie(name, value, path string) {
	expires := time.Now().Add(interactionTTL).UTC().Format(http.TimeFormat)
	r.setSigned(name, value, "; path="+path+"; expires="+expires, "")
}

func (r *request) clearCookie(name, path string) {
	r.setSigned(name, "", "; path="+path+"; expires="+past, "")
}
