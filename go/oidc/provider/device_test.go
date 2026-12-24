package provider

import (
	"context"
	"net/http/httptest"
	"testing"

	"github.com/lobehub/lobehub/go/oidc/store"
	"github.com/lobehub/lobehub/go/testdb"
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
