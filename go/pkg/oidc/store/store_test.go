package store_test

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
	queries "github.com/lobehub/lobehub/go/pkg/oidc/store/db"
	"github.com/lobehub/lobehub/go/pkg/testdb"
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
			first, err := s.AnswerDeviceCode(t.Context(), &answer, false)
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

// A request that ends early gives the code back. It must not take it from the
// browser that has got it meanwhile.
func TestOnlyItsHolderReleasesADeviceCode(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	s := store.New(db.Service(t))
	now := time.Now().Unix()
	code := store.Token{Meta: store.Meta{ID: "code", Kind: store.DeviceCode, IssuedAt: now, Expires: now + 60}, ClientID: "c"}
	if err := s.SaveToken(t.Context(), &code, ""); err != nil {
		t.Fatal(err)
	}
	answer := func(claim string, inFlight, resumed bool) bool {
		it := code
		it.Claim, it.InFlight = claim, &inFlight
		saved, err := s.AnswerDeviceCode(t.Context(), &it, resumed)
		if err != nil {
			t.Fatal(err)
		}
		return saved
	}
	if !answer("first", true, false) || answer("second", false, true) || answer("second", true, false) {
		t.Error("the second browser has got the code")
	}
	if !answer("first", false, true) || !answer("second", true, false) || answer("first", false, true) {
		t.Error("the code did not go to the second browser")
	}
}

// Node fills the user column with whoever started the authorization of the
// device in a browser. Only the data says who has approved it.
func TestADeviceCodeFromNodeCanBeClaimed(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	s := store.New(db.Service(t))
	now := time.Now().Unix()
	code := store.Token{Meta: store.Meta{ID: "code", Kind: store.DeviceCode, IssuedAt: now, Expires: now + 60}, ClientID: "c"}
	if err := s.SaveToken(t.Context(), &code, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Owner.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_a')"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Owner.Exec(t.Context(), "UPDATE oidc_device_codes SET user_id = 'user_a'"); err != nil {
		t.Fatal(err)
	}
	if first, err := s.AnswerDeviceCode(t.Context(), &code, false); err != nil || !first {
		t.Errorf("claimed: %v, %v", first, err)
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

// The user can revoke a grant while its client is refreshing.
func TestARevokedRefreshTokenHasNoSuccessor(t *testing.T) {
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
	now := time.Now().Unix()
	token := func(id string) *store.Token {
		return &store.Token{
			Meta:      store.Meta{ID: id, Kind: store.RefreshToken, IssuedAt: now, Expires: now + 60},
			AccountID: "user_a", ClientID: "c",
		}
	}
	if err := s.SaveToken(t.Context(), token("old"), ""); err != nil {
		t.Fatal(err)
	}
	// It is good for more than one use during the grace period.
	var first, second time.Time
	for next, consumed := range map[string]*time.Time{"next": &first, "another": &second} {
		if rotated, err := s.Rotate(t.Context(), "old", token(next)); err != nil || !rotated {
			t.Fatalf("got %v, %v", rotated, err)
		}
		if err := db.Owner.QueryRow(t.Context(), "SELECT consumed_at FROM oidc_refresh_tokens WHERE id = 'old'").Scan(consumed); err != nil {
			t.Fatal(err)
		}
	}
	if !first.Equal(second) {
		t.Errorf("the grace period moved from %s to %s", first, second)
	}

	if rotated, err := s.Rotate(t.Context(), "revoked", token("late")); err != nil || rotated {
		t.Errorf("got %v, %v", rotated, err)
	}
	if late, err := s.Token(t.Context(), store.RefreshToken, "late"); err != nil || late != nil {
		t.Errorf("got %+v, %v", late, err)
	}
}

// The user has to create a new token when the first one is lost.
func TestARegistrationTokenStaysGoodWhenTheAppCannotBeSaved(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	if _, err := db.Owner.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_a')"); err != nil {
		t.Fatal(err)
	}
	s := store.New(db.Service(t))
	if err := s.SaveRegistrationToken(t.Context(), "token", store.RegistrationOwner{UserID: "user_a"}, time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	app := queries.CreateClientParams{
		ID: "lcd_app", Name: "App", RedirectUris: []string{}, Grants: []string{}, ResponseTypes: []string{}, Scopes: []string{},
	}
	broken := app
	broken.Scopes = nil
	if _, err := s.Register(t.Context(), "token", broken); err == nil {
		t.Fatal("saved an app without scopes")
	}
	for _, want := range []bool{true, false} {
		if first, err := s.Register(t.Context(), "token", app); err != nil || first != want {
			t.Errorf("registered: %v, %v, want %v", first, err, want)
		}
	}
}

// Two tabs can sign in at once, and one can sign out while another is busy.
func TestASessionThatHasEndedDoesNotComeBack(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	if _, err := db.Owner.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_a')"); err != nil {
		t.Fatal(err)
	}
	s := store.New(db.Service(t))
	session := func(id string) *store.Session {
		return &store.Session{Meta: store.Meta{ID: id, Kind: "Session", Expires: time.Now().Unix() + 60}, UID: "uid", AccountID: "user_a"}
	}
	save := func(id, stored string, want bool) {
		t.Helper()
		if saved, err := s.SaveSession(t.Context(), session(id), stored, ""); err != nil || saved != want {
			t.Errorf("save %q, stored as %q: %v, %v", id, stored, saved, err)
		}
	}
	save("first", "", true)
	save("first", "first", true)

	var renewed atomic.Int32
	var requests sync.WaitGroup
	for i := range 8 {
		requests.Go(func() {
			saved, err := s.SaveSession(t.Context(), session("next"+string(rune('a'+i))), "first", "")
			if err != nil {
				t.Error(err)
			}
			if saved {
				renewed.Add(1)
			}
		})
	}
	requests.Wait()
	save("first", "first", false)
	var left int
	if err := db.Owner.QueryRow(t.Context(), "SELECT count(*) FROM oidc_sessions").Scan(&left); err != nil {
		t.Fatal(err)
	}
	if renewed.Load() != 1 || left != 1 {
		t.Errorf("renewed %d times, with %d sessions", renewed.Load(), left)
	}
}

// The browser may have gone on with another answer.
func TestAnAnswerThatIsTooLateApprovesNothing(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	if _, err := db.Owner.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_a')"); err != nil {
		t.Fatal(err)
	}
	s := store.New(db.Service(t))
	expires := time.Now().Unix() + 60
	it := &store.Interaction{Meta: store.Meta{ID: "it", Expires: expires}}
	grant := &store.Grant{Meta: store.Meta{ID: "grant", Kind: "Grant", Expires: expires}, AccountID: "user_a", ClientID: "c"}
	if err := s.SaveInteraction(t.Context(), it, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.TakeInteraction(t.Context(), it.ID); err != nil {
		t.Fatal(err)
	}
	if updated, err := s.UpdateInteraction(t.Context(), it, grant, "user_a"); err != nil || updated {
		t.Errorf("updated: %v, %v", updated, err)
	}
	if saved, err := s.Grant(t.Context(), grant.ID); err != nil || saved != nil {
		t.Errorf("got %v, %v", saved, err)
	}
}

// counter counts what a store asks the database.
type counter struct{ count int }

func (c *counter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	c.count++
	return ctx
}
func (*counter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// Every login on the service's own domain adds a grant, and the database sorts
// all of them for each page. The pages grow, so that a user with many of them
// does not wait for hundreds of queries.
func TestManyGrantsTakeFewQueries(t *testing.T) {
	db := testdb.Open(t, "grants.sql", "lobehub_oidc")
	if _, err := db.Owner.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_a')"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Owner.Exec(t.Context(), `INSERT INTO oidc_grants (id, data, expires_at, user_id, client_id, created_at)
		SELECT 'g' || i, jsonb_build_object('jti', 'g' || i), now() + interval '1 day', 'user_a', 'c', now() - i * interval '1 minute'
		FROM generate_series(1, 5000) i`); err != nil {
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(db.URL)
	if err != nil {
		t.Fatal(err)
	}
	asked := &counter{}
	config.ConnConfig.Tracer = asked
	pool, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for want, most := range map[string]int{"g1": 1, "g5000": 5, "none": 6} {
		asked.count = 0
		var seen []string
		found, err := store.New(pool).HasGrant(t.Context(), "user_a", "c", func(it *store.Grant) bool {
			seen = append(seen, it.ID)
			return it.ID == want
		})
		if err != nil || found != (want != "none") {
			t.Fatalf("%s: %v, %v", want, found, err)
		}
		if asked.count > most {
			t.Errorf("%s took %d queries", want, asked.count)
		}
		if want != "g1" && (len(seen) != 5000 || seen[0] != "g1" || seen[4999] != "g5000") {
			t.Errorf("%s: read %d grants", want, len(seen))
		}
	}
}
