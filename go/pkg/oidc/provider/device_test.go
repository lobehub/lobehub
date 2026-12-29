package provider

import (
	"context"
	"net/http/httptest"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

// A browser that has gone away cancels its request. The user must be able to
// enter the code again.
func TestACodeIsReleasedWhenTheBrowserIsGone(t *testing.T) {
	db := testdb.Open(t, "../store/grants.sql", "lobehub_oidc")
	state := store.New(db.Service(t))
	code := &store.Token{Meta: meta(store.DeviceCode, "code", shortTTL), ClientID: "c", InFlight: pointer(true)}
	if err := state.SaveToken(t.Context(), code, ""); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	r := &request{Provider: &Provider{store: state}, r: httptest.NewRequestWithContext(ctx, "POST", "/device", nil)}
	if err := r.releaseCode(code); err != nil {
		t.Fatal(err)
	}
	if left, err := state.Token(t.Context(), store.DeviceCode, code.ID); err != nil || left == nil || *left.InFlight {
		t.Errorf("got %+v, %v", left, err)
	}
}

// The code can be released and claimed by another browser while the first one
// still has its question. Its answer is not for that claim.
func TestAnAnswerIsOnlyForItsOwnClaimOfACode(t *testing.T) {
	db := testdb.Open(t, "../store/grants.sql", "lobehub_oidc")
	state := store.New(db.Service(t))
	code := &store.Token{Meta: meta(store.DeviceCode, "code", shortTTL), ClientID: "c", InFlight: pointer(true), Claim: "second"}
	if err := state.SaveToken(t.Context(), code, ""); err != nil {
		t.Fatal(err)
	}
	// Node keeps no claim when it saves a code.
	saved := &store.Token{Meta: meta(store.DeviceCode, "by Node", shortTTL), ClientID: "c", InFlight: pointer(true)}
	if err := state.SaveToken(t.Context(), saved, ""); err != nil {
		t.Fatal(err)
	}
	for _, it := range []struct {
		code, claim string
		ok          bool
	}{
		{code.ID, "first", false}, {code.ID, "", false}, {code.ID, "second", true}, {saved.ID, "any", true},
	} {
		r := &request{
			Provider: &Provider{store: state}, r: httptest.NewRequest("GET", "/device/uid", nil),
			interaction: &store.Interaction{DeviceCode: it.code, CID: it.claim},
		}
		if got, err := r.interactionCode(); err != nil || (got != nil) != it.ok {
			t.Errorf("%+v: got %+v, %v", it, got, err)
		}
	}
}

// The user can answer on another domain than the one that the device asked.
func TestAGrantKeepsWhereTheDeviceAsked(t *testing.T) {
	browser := business.Entry{Forwarded: true, Host: "app.lobehub.test"}
	for _, asked := range []business.Entry{{Forwarded: true, Host: "api.lobehub.test"}, {Host: "id.test"}} {
		if got := grantEntry(browser, &store.Token{Direct: !asked.Forwarded, Host: asked.Host}); got != asked {
			t.Errorf("got %+v, want %+v", got, asked)
		}
	}
	// A code that Node has saved does not say.
	if got := grantEntry(browser, &store.Token{}); got != browser {
		t.Errorf("got %+v", got)
	}
}
