package provider

import (
	"net/url"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// The main service sends somebody who is signed out to the sign-in page of the
// client. On the service's own domain only the address of the step tells it
// which client that is.
func TestPageForAClientWithItsOwnSignIn(t *testing.T) {
	app, _ := url.Parse("https://lobehub.test")
	page := func(forwarded bool) string {
		r := &request{
			Provider: &Provider{config: Config{Deployment: business.Deployment{AppURL: app}}},
			client:   &clients.Client{ID: "app-desktop", OwnSignIn: true},
			entry:    business.Entry{Forwarded: forwarded},
			params:   Params{"client_id": "app-desktop", "state": "a b", "ui_locales": "zh-CN"},
			session:  &browserSession{Session: newSession(), temporary: !forwarded},
		}
		return r.pageFor(&store.Interaction{Meta: store.Meta{ID: "uid"}, Prompt: store.Prompt{Name: "login"}})
	}
	for forwarded, want := range map[bool]string{
		true:  "/oidc/app-sign-in/uid?hl=zh-CN",
		false: "https://lobehub.test/oidc/app-sign-in/uid?client_id=app-desktop&state=a+b&hl=zh-CN",
	} {
		if got := page(forwarded); got != want {
			t.Errorf("forwarded %v: %s", forwarded, got)
		}
	}
}

func TestAnAnswerKeepsHowTheClientReachedTheService(t *testing.T) {
	for _, want := range []business.Entry{{Forwarded: true, Host: "lobehub.test"}, {Host: "id.test"}} {
		it := &store.Interaction{Direct: !want.Forwarded, Host: want.Host}
		if got, err := (&Provider{}).interactionEntry(t.Context(), it); err != nil || got != want {
			t.Errorf("got %+v, %v, want %+v", got, err, want)
		}
	}
}

// The automatic page signs the user in without them. A client that wants to
// know when the user signed in must not get the time of that.
// The page for that does not send somebody who is signed out to sign in, but the
// address below /oidc does.
func TestTheUserIsAskedWhenTheClientWantsTheTime(t *testing.T) {
	app, _ := url.Parse("https://lobehub.test")
	for _, it := range []struct {
		client clients.Client
		params Params
		page   string
	}{
		{page: "/oidc/session-sign-in/"},
		{client: clients.Client{RequireAuthTime: true}, page: "/oidc/confirm-sign-in/"},
		{params: Params{"max_age": "60"}, page: "/oidc/confirm-sign-in/"},
		{params: Params{"prompt": "login"}, page: "/oidc/confirm-sign-in/"},
	} {
		it.client.ID, it.client.ApplicationType = "app", "web"
		r := &request{
			Provider: &Provider{config: Config{Deployment: business.Deployment{AppURL: app}}},
			client:   &it.client,
			params:   it.params,
			session:  &browserSession{Session: newSession(), temporary: true},
		}
		got := r.pageFor(&store.Interaction{Meta: store.Meta{ID: "uid"}, Prompt: store.Prompt{Name: "login"}})
		if got != "https://lobehub.test"+it.page+"uid" {
			t.Errorf("%+v %v: %s", it.client, it.params, got)
		}
	}
}

// Only where the browser goes may change with it: clients have stored the
// address of the API and the issuer.
func TestThePagesCanBeOnAnotherDomain(t *testing.T) {
	p := apiProvider(t, "id.test")
	p.slots.Pages = func(business.Deployment) *url.URL { return &url.URL{Scheme: "https", Host: "pages.test"} }
	open := func(entry business.Entry) *request {
		return &request{
			Provider: p,
			client:   &clients.Client{ID: "app"},
			entry:    entry,
			session:  &browserSession{Session: newSession(), temporary: !entry.Forwarded},
		}
	}
	it := &store.Interaction{Meta: store.Meta{ID: "uid"}, Prompt: store.Prompt{Name: "consent"}}
	direct, forwarded := open(business.Entry{Host: "id.test"}), open(business.Entry{Forwarded: true, Host: "lobehub.test"})
	if got := direct.pageFor(it); got != "https://pages.test/oauth/consent/uid" {
		t.Errorf("direct: %s", got)
	}
	if got := forwarded.pageFor(it); got != "/oauth/consent/uid" {
		t.Errorf("forwarded: %s", got)
	}
	if got := addressOf(resources(p.config, nil), apiPath); got != "https://lobehub.test/api/v1" {
		t.Errorf("API: %s", got)
	}
	if got := p.forwardedBase(); got != "https://lobehub.test/oidc" {
		t.Errorf("issuer behind the main service: %s", got)
	}
}
