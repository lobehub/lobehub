package server_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	hellov1 "github.com/lobehub/lobehub/go/gen/lobehub/hello/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/hello/v1/hellov1connect"
	"github.com/lobehub/lobehub/go/server"
	"github.com/lobehub/lobehub/go/testdb"
)

const token = "test-token-of-the-lobehub-server"

// open creates a database with two clients that count and one that does not.
func open(t *testing.T) testdb.DB {
	t.Helper()
	db := testdb.Open(t, "../oidc/store/grants.sql", "lobehub_oidc")
	_, err := db.Owner.Exec(t.Context(), `INSERT INTO oidc_clients (id, name, redirect_uris, grants, response_types, scopes, enabled)
		VALUES ('on', 'a', '{}', '{}', '{}', '{}', true), ('unset', 'b', '{}', '{}', '{}', '{}', NULL), ('off', 'c', '{}', '{}', '{}', '{}', false)`)
	if err != nil {
		t.Fatal(err)
	}
	return db
}

func start(t *testing.T, db testdb.DB, slots business.Slots) (address string, closeDB func()) {
	t.Helper()
	credentials, err := caller.ParseCredentials("lobehub-server=" + token)
	if err != nil {
		t.Fatal(err)
	}
	pool := db.Service(t)
	handler, err := server.Handler(slots, credentials, pool)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handler)
	t.Cleanup(s.Close)
	return s.URL, pool.Close
}

func say(ctx context.Context, address, token, name string) (*hellov1.SayHelloResponse, error) {
	authorize := connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			r.Header().Set("Authorization", "Bearer "+token)
			return next(ctx, r)
		}
	})
	client := hellov1connect.NewHelloServiceClient(http.DefaultClient, address, connect.WithInterceptors(authorize))
	return client.SayHello(ctx, &hellov1.SayHelloRequest{Name: name})
}

func status(t *testing.T, url string) int {
	t.Helper()
	r, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	_ = r.Body.Close()
	return r.StatusCode
}

func TestHello(t *testing.T) {
	db := open(t)
	address, closeDB := start(t, db, business.Default())

	got, err := say(t.Context(), address, token, "Go")
	if err != nil {
		t.Fatal(err)
	}
	if got.GetMessage() != "Hello, Go!" || got.GetCaller() != "lobehub-server" || got.GetEnabledClientCount() != 2 {
		t.Errorf("got %v", got)
	}
	for path, want := range map[string]int{"/healthz": 200, "/readyz": 200, "/unknown": 401} {
		if code := status(t, address+path); code != want {
			t.Errorf("%s: %d, want %d", path, code, want)
		}
	}
	if _, err := say(t.Context(), address, "wrong", "Go"); connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Errorf("wrong token: %v", err)
	}
	if _, err := say(t.Context(), address, token, ""); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("empty name: %v", err)
	}

	closeDB()
	_, err = say(t.Context(), address, token, "Go")
	if connect.CodeOf(err) != connect.CodeUnavailable || strings.Contains(err.Error(), "pool") {
		t.Errorf("without a database: %v", err)
	}
	if code := status(t, address+"/readyz"); code != http.StatusServiceUnavailable {
		t.Errorf("/readyz without a database: %d", code)
	}
	if code := status(t, address+"/healthz"); code != 200 {
		t.Errorf("/healthz without a database: %d", code)
	}
}

func TestTheServiceMayOnlyDoWhatItIsGranted(t *testing.T) {
	pool := open(t).Service(t)
	for _, sql := range []string{
		"SELECT id FROM users",
		"UPDATE oidc_clients SET enabled = false",
	} {
		if _, err := pool.Exec(t.Context(), sql); err == nil || !strings.Contains(err.Error(), "42501") {
			t.Errorf("%s: %v", sql, err)
		}
	}
}

func TestASlotThatIsNotSetStopsTheStart(t *testing.T) {
	if _, err := server.Handler(business.Slots{}, nil, nil); err == nil {
		t.Fatal("started")
	}
}

func TestASlotError(t *testing.T) {
	db := open(t)
	for _, test := range []struct {
		name    string
		err     error
		code    connect.Code
		message string
	}{
		{"meant for the caller", connect.NewError(connect.CodePermissionDenied, errors.New("not today")), connect.CodePermissionDenied, "not today"},
		{"unexpected", errors.New("dial tcp 10.0.0.1:5432: refused"), connect.CodeInternal, "the greeting failed"},
	} {
		slots := business.Default()
		slots.Greeting = func(context.Context, string) (string, error) { return "", test.err }
		address, _ := start(t, db, slots)
		_, err := say(t.Context(), address, token, "Go")
		var got *connect.Error
		if !errors.As(err, &got) || got.Code() != test.code || got.Message() != test.message {
			t.Errorf("%s: got %v", test.name, err)
		}
	}
}

// TestTypeScriptClient runs the end-to-end tests of packages/proto against
// this server. It needs the JavaScript dependencies, so it has to be asked for.
func TestTypeScriptClient(t *testing.T) {
	if os.Getenv("GO_TEST_TYPESCRIPT") == "" {
		t.Skip("GO_TEST_TYPESCRIPT is not set")
	}
	address, _ := start(t, open(t), business.Default())
	cmd := exec.CommandContext(t.Context(), "pnpm", "run", "test:e2e")
	cmd.Dir = "../../packages/proto"
	cmd.Env = append(os.Environ(), "GO_SERVICE_URL="+address, "GO_SERVICE_TOKEN="+token)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}
