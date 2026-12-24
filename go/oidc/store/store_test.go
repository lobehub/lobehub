package store_test

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/oidc/store"
	"github.com/lobehub/lobehub/go/testdb"
)

// A code is good for one set of tokens, however many requests bring it at once.
func TestOnlyOneRequestRedeemsACode(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	for _, sql := range []string{
		"INSERT INTO users (id) VALUES ('user_a')",
		"INSERT INTO oidc_clients (id, name, redirect_uris, grants, response_types, scopes) VALUES ('c', 'c', '{}', '{}', '{}', '{}')",
	} {
		if _, err := db.Owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	s := store.New(db.Service(t))
	token := func(kind, id string) *store.Token {
		now := time.Now().Unix()
		return &store.Token{
			Meta:      store.Meta{ID: id, Kind: kind, IssuedAt: now, Expires: now + 60},
			AccountID: "user_a", ClientID: "c",
		}
	}
	for _, kind := range []string{store.AuthorizationCode, store.DeviceCode} {
		code := token(kind, "code of kind "+kind)
		if err := s.SaveToken(t.Context(), code, ""); err != nil {
			t.Fatal(err)
		}
		var redeemed atomic.Int32
		var requests sync.WaitGroup
		for i := range 8 {
			requests.Go(func() {
				first, err := s.Redeem(t.Context(), code, token(store.RefreshToken, kind+string(rune('a'+i))))
				if err != nil {
					t.Error(err)
				}
				if first {
					redeemed.Add(1)
				}
			})
		}
		requests.Wait()
		var saved int
		if err := db.Owner.QueryRow(t.Context(), "SELECT count(*) FROM oidc_refresh_tokens WHERE id LIKE $1", kind+"%").Scan(&saved); err != nil {
			t.Fatal(err)
		}
		if redeemed.Load() != 1 || saved != 1 {
			t.Errorf("%s: redeemed %d times, with %d refresh tokens", kind, redeemed.Load(), saved)
		}
	}
}

// Two browsers can confirm the code of one device.
func TestOnlyOneAnswerClaimsADeviceCode(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	s := store.New(db.Service(t))
	now := time.Now().Unix()
	inFlight := true
	code := store.Token{Meta: store.Meta{ID: "code", Kind: store.DeviceCode, IssuedAt: now, Expires: now + 60}, ClientID: "c"}
	if err := s.SaveToken(t.Context(), &code, ""); err != nil {
		t.Fatal(err)
	}
	var claimed atomic.Int32
	var requests sync.WaitGroup
	for i := range 8 {
		answer := code
		if i%2 == 0 {
			answer.InFlight = &inFlight
		} else {
			answer.Error = "access_denied"
		}
		requests.Go(func() {
			first, err := s.ClaimDeviceCode(t.Context(), &answer)
			if err != nil {
				t.Error(err)
			}
			if first {
				claimed.Add(1)
			}
		})
	}
	requests.Wait()
	if claimed.Load() != 1 {
		t.Errorf("claimed %d times", claimed.Load())
	}
}

// A code that is used up without its tokens would force the user to start over.
func TestACodeStaysGoodWhenItsTokenCannotBeSaved(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	if _, err := db.Owner.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_a')"); err != nil {
		t.Fatal(err)
	}
	s := store.New(db.Service(t))
	now := time.Now().Unix()
	code := &store.Token{
		Meta:      store.Meta{ID: "code", Kind: store.DeviceCode, IssuedAt: now, Expires: now + 60},
		AccountID: "user_a", ClientID: "c",
	}
	if err := s.SaveToken(t.Context(), code, ""); err != nil {
		t.Fatal(err)
	}
	// No such user.
	refresh := &store.Token{
		Meta:      store.Meta{ID: "refresh", Kind: store.RefreshToken, IssuedAt: now, Expires: now + 60},
		AccountID: "nobody", ClientID: "c",
	}
	if _, err := s.Redeem(t.Context(), code, refresh); err == nil {
		t.Fatal("saved")
	}
	if left, err := s.Token(t.Context(), store.DeviceCode, code.ID); err != nil || left == nil {
		t.Errorf("got %v, %v", left, err)
	}
}
