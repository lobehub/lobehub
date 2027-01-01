package modelclient

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

const providerRow = "00000000-0000-4000-8000-000000000001"

// database gives a test its own schema with one connected provider, and the
// store of a worker.
func database(t *testing.T) (*pgxpool.Pool, *store.Store) {
	t.Helper()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db := testdb.Open(t, "../store/grants.sql", "lobehub_agent_runtime")
	pool := db.Owner
	_, err := pool.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_1')")
	must(err)
	_, err = pool.Exec(t.Context(), "INSERT INTO ai_providers (_id, id, user_id) VALUES ($1, 'chatgpt', 'user_1')", providerRow)
	must(err)
	return pool, store.New(db.Service(t))
}

func (u *Upstream) save(t *testing.T, pool *pgxpool.Pool, fields *js.Object) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), "UPDATE ai_providers SET key_vaults = $1", u.vault.seal(fields)); err != nil {
		t.Error(err)
	}
}

func (u *Upstream) saved(t *testing.T) string {
	t.Helper()
	fields, err := u.providerVault(t.Context(), providerRow)
	if err != nil {
		t.Fatal(err)
	}
	return string(js.Stringify(fields))
}

func connection(access, refresh string, expires time.Duration) *js.Object {
	return js.Obj("oauthAccessToken", access, "oauthAccountId", "acc", "oauthRefreshToken", refresh, "oauthTokenExpiresAt",
		fmt.Sprint(time.Now().Add(expires).UnixMilli()), "other", "kept")
}

func chatGPT() *agentruntimev1.ModelRoute {
	return &agentruntimev1.ModelRoute{Provider: "chatgpt", Model: "gpt-5", ApiType: "chatgpt", Credential: &agentruntimev1.Credential{ProviderRowId: providerRow}}
}

// office is a token endpoint where a refresh token works once.
type office struct {
	mu    sync.Mutex
	valid string
	count int
}

func (o *office) answer(out http.ResponseWriter, r *http.Request) {
	if r.URL.Host != "auth.openai.com" {
		refuse(out, 418, r.Header.Get("Authorization")+" "+r.Header.Get("Chatgpt-Account-Id"))
		return
	}
	time.Sleep(30 * time.Millisecond) // long enough for the other worker to come
	o.mu.Lock()
	defer o.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	form, _ := url.ParseQuery(string(body))
	if form.Get("grant_type") != "refresh_token" || form.Get("client_id") == "" || form.Get("refresh_token") != o.valid {
		out.WriteHeader(400)
		_, _ = io.WriteString(out, `{"error":"invalid_grant"}`)
		return
	}
	o.count++
	o.valid = fmt.Sprintf("r%d", o.count)
	_, _ = fmt.Fprintf(out, `{"access_token":"a%d","refresh_token":%q,"expires_in":3600}`, o.count, o.valid)
}

func TestRotatingTokens(t *testing.T) {
	pool, db := database(t)
	desk := &office{valid: "r0"}
	u, w, _ := lonely(t, nil, desk.answer)
	u.Vaults = db
	u.save(t, pool, connection("a0", "r0", time.Hour))

	bearer := func() string {
		t.Helper()
		_, err := u.Call(t.Context(), ask(chatGPT()), none)
		return failureOf(t, err).Message
	}
	if said := bearer(); !strings.Contains(said, "Bearer a0 acc") || desk.count != 0 {
		t.Fatalf("a fresh token: %s after %d renewals", said, desk.count)
	}
	// Two workers with many turns at once renew one time.
	u.save(t, pool, connection("a0", "r0", 119*time.Second))
	second := newUpstream(t, Config{Vaults: u.Vaults}, nil)
	second.web.open = w
	w.said = nil
	var all sync.WaitGroup
	for i := range 20 {
		all.Go(func() {
			worker := []*Upstream{u, second}[i%2]
			_, err := worker.Call(t.Context(), ask(chatGPT()), none)
			if err == nil || !strings.Contains(err.Error(), "Bearer a1 acc") {
				t.Errorf("got %v", err)
			}
		})
	}
	all.Wait()
	if asked := strings.Count(w.hosts(), "auth.openai.com"); asked != 1 {
		t.Errorf("the vendor was asked %d times", asked)
	}
	if desk.count != 1 || !strings.Contains(u.saved(t), `"other":"kept"`) || !strings.Contains(u.saved(t), `"oauthRefreshToken":"r1"`) {
		t.Fatalf("%d renewals, %s", desk.count, u.saved(t))
	}
	if said := bearer(); !strings.Contains(said, "Bearer a1") || desk.count != 1 {
		t.Fatalf("%s after %d renewals", said, desk.count)
	}
}

func TestSpentToken(t *testing.T) {
	pool, db := database(t)
	desk := &office{valid: "theirs"}
	u, _, waits := lonely(t, nil, desk.answer)
	u.Vaults = db
	call := func(other func()) error {
		*waits = nil
		sleep := u.sleep
		defer func() { u.sleep = sleep }()
		u.sleep = func(ctx context.Context, wait time.Duration) error {
			if other != nil {
				other()
				other = nil
			}
			return sleep(ctx, wait)
		}
		u.save(t, pool, connection("a0", "used", 0))
		_, err := u.Call(t.Context(), ask(chatGPT()), none)
		return err
	}
	// Nobody else had it: the connection is dead and stays for people to look at.
	failure := failureOf(t, call(nil))
	if failure.Type != "InvalidProviderAPIKey" || !strings.Contains(failure.Message, `"chatgpt"`) || !strings.Contains(u.saved(t), `"used"`) {
		t.Errorf("%+v", failure)
	}
	// Another server renewed and stores what it got a moment later.
	if err := call(func() { u.save(t, pool, connection("theirs", "x", time.Hour)) }); !strings.Contains(err.Error(), "Bearer theirs") || desk.count != 0 {
		t.Errorf("%v after %d renewals", err, desk.count)
	}
	// What it stored is about to expire as well, so its refresh token is used once.
	if err := call(func() { u.save(t, pool, connection("old", "theirs", 0)) }); !strings.Contains(err.Error(), "Bearer a1") || desk.count != 1 {
		t.Errorf("%v after %d renewals", err, desk.count)
	}
	if err := call(func() { u.save(t, pool, connection("old", "also used", 0)) }); failureOf(t, err).Type != "InvalidProviderAPIKey" {
		t.Error(err)
	}
}

func TestStopDuringRenewal(t *testing.T) {
	pool, db := database(t)
	desk := &office{valid: "r0"}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, r *http.Request) {
		stop()
		desk.answer(out, r)
	})
	u.Vaults = db
	u.save(t, pool, connection("a0", "r0", 0))
	if _, err := u.Call(ctx, ask(chatGPT()), none); !errors.Is(err, context.Canceled) {
		t.Errorf("a stopped turn got %v", err)
	}
	if !strings.Contains(u.saved(t), `"oauthRefreshToken":"r1"`) {
		t.Errorf("the new token is lost after %s: %s", w.hosts(), u.saved(t))
	}
}

// shaky loses the first writes.
type shaky struct {
	Vaults
	broken int
}

func (s *shaky) ChangeProviderVault(ctx context.Context, row string, change func(string) (string, error)) error {
	return s.Vaults.ChangeProviderVault(ctx, row, func(vault string) (string, error) {
		next, err := change(vault)
		if err == nil && s.broken > 0 {
			s.broken--
			err = errors.New("connection lost")
		}
		return next, err
	})
}

func TestRenewedTokensAreKept(t *testing.T) {
	pool, db := database(t)
	for _, broken := range []int{2, 100} {
		desk := &office{valid: "r0"}
		u, _, _ := lonely(t, nil, desk.answer)
		u.Vaults = &shaky{db, broken}
		u.save(t, pool, connection("a0", "r0", 0))
		_, err := u.Call(t.Context(), ask(chatGPT()), none)
		if !strings.Contains(err.Error(), "Bearer a1") || desk.count != 1 || strings.Contains(u.saved(t), `"r1"`) != (broken == 2) {
			t.Errorf("%d lost writes: %v, %s", broken, err, u.saved(t))
		}
	}
}

func TestDisconnected(t *testing.T) {
	pool, db := database(t)
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { out.WriteHeader(500) })
	u.Vaults = db
	_, err := u.Call(t.Context(), ask(chatGPT()), none)
	if refusalOf(t, err).Type != "InvalidProviderAPIKey" || len(w.said) != 0 {
		t.Error(err)
	}
	u.save(t, pool, connection("a0", "r0", 0))
	if _, err = u.Call(t.Context(), ask(chatGPT()), none); failureOf(t, err).Message != "Failed to refresh access token: 500" {
		t.Error(err)
	}
	if _, err = pool.Exec(t.Context(), "DELETE FROM ai_providers"); err != nil {
		t.Fatal(err)
	}
	if _, err = u.Call(t.Context(), ask(chatGPT()), none); refusalOf(t, err).Type != "InvalidProviderAPIKey" {
		t.Error(err)
	}
}

func TestExpiry(t *testing.T) {
	u, _, _ := lonely(t, nil, nil)
	now := time.UnixMilli(recordedNow)
	u.Now = func() time.Time { return now }
	jwt := func(after time.Duration) string {
		return "h." + base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf(`{"exp":%d}`, now.Add(after).Unix()))) + ".s"
	}
	at := func(after time.Duration) string { return fmt.Sprint(now.Add(after).UnixMilli()) }
	for _, test := range []struct {
		access string
		stored any
		want   bool
	}{
		{"opaque", at(121 * time.Second), false}, {"opaque", at(120 * time.Second), true}, {"opaque", js.Undefined, true}, {"opaque", "", true},
		{jwt(2 * time.Hour), js.Undefined, false}, {jwt(time.Minute), at(time.Hour), true}, {jwt(time.Hour), at(time.Minute), true},
		{jwt(time.Hour), float64(now.Add(time.Hour).UnixMilli()), false}, {"a.b", "soon", true},
	} {
		if got := u.expiring(js.Obj("oauthAccessToken", test.access, "oauthTokenExpiresAt", test.stored)); got != test.want {
			t.Errorf("%s %v: %t", test.access, test.stored, got)
		}
	}
}
