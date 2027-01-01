package server

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/api/v1/apiv1connect"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/caller"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

var token = strings.Repeat("t", 32)

// host is the main server. It knows one user by a cookie.
type host struct {
	asked []*apiv1.AuthenticateRequest
}

func (h *host) Authenticate(_ context.Context, r *apiv1.AuthenticateRequest) (*apiv1.AuthenticateResponse, error) {
	h.asked = append(h.asked, r)
	switch r.Headers["cookie"] {
	case "session=ada":
		return &apiv1.AuthenticateResponse{Result: &apiv1.AuthenticateResponse_Identity{Identity: &apiv1.Identity{
			UserId: "ada", WorkspaceId: r.Headers["x-workspace-id"],
		}}}, nil
	case "broken":
		return nil, errors.New("a secret of the main server")
	case "nobody":
		return &apiv1.AuthenticateResponse{}, nil
	}
	return &apiv1.AuthenticateResponse{Result: &apiv1.AuthenticateResponse_Refusal{Refusal: &apiv1.Refusal{
		Code: "unauthenticated", Message: "sign in", Headers: map[string]string{"X-Auth-Required": "true"},
	}}}, nil
}

func serve(t *testing.T, pool *pgxpool.Pool, hostToken string) (*host, string) {
	t.Helper()
	credentials, err := caller.ParseCredentials("api=" + token)
	if err != nil {
		t.Fatal(err)
	}
	main := &host{}
	mux := http.NewServeMux()
	mux.Handle(apiv1connect.NewHostServiceHandler(main))
	hostServer := httptest.NewServer(credentials.Require(mux))
	t.Cleanup(hostServer.Close)

	s := httptest.NewUnstartedServer(nil)
	s.Config = newServer(New(pool, identity.New(hostServer.URL, hostToken), newMetrics(pool), time.Now), defaultTimeouts)
	s.Start()
	t.Cleanup(s.Close)
	return main, s.URL
}

// unused is a pool for requests that end before the database.
func unused(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(t.Context(), "postgres://127.0.0.1:1/unused?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func post(t *testing.T, url, cookie string) (*http.Response, string) {
	t.Helper()
	r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url, strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Cookie", cookie)
	answer, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = answer.Body.Close() }()
	body, err := io.ReadAll(answer.Body)
	if err != nil {
		t.Fatal(err)
	}
	return answer, string(body)
}

const rankModels = apiv1connect.StatsServiceRankModelsProcedure

func TestWhoIsRefused(t *testing.T) {
	_, url := serve(t, unused(t), token)
	for _, it := range []struct {
		cookie string
		status int
		code   string
	}{
		{"", http.StatusUnauthorized, "unauthenticated"},
		// Not signed out: the apps would throw the session away.
		{"broken", http.StatusServiceUnavailable, "unavailable"},
		{"nobody", http.StatusInternalServerError, "internal"},
	} {
		answer, body := post(t, url+Prefix+rankModels, it.cookie)
		if answer.StatusCode != it.status || !strings.Contains(body, `"code":"`+it.code+`"`) || strings.Contains(body, "secret") {
			t.Errorf("%q: got %d %s", it.cookie, answer.StatusCode, body)
		}
		if required := answer.Header.Get("X-Auth-Required"); (required == "true") != (it.status == http.StatusUnauthorized) {
			t.Errorf("%q: X-Auth-Required is %q", it.cookie, required)
		}
		if got := answer.Header.Get("Cache-Control"); got != "no-store" {
			t.Errorf("%q: Cache-Control is %q", it.cookie, got)
		}
	}
}

// The main server answers "unauthenticated" to this service then, not to the user.
func TestAWrongTokenDoesNotSignAnybodyOut(t *testing.T) {
	_, url := serve(t, unused(t), strings.Repeat("x", 32))
	if answer, body := post(t, url+Prefix+rankModels, "session=ada"); answer.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("got %d %s", answer.StatusCode, body)
	}
}

func TestAnErrorOfTheDatabaseStaysHere(t *testing.T) {
	_, url := serve(t, unused(t), token)
	answer, body := post(t, url+Prefix+rankModels, "session=ada")
	if answer.StatusCode != http.StatusInternalServerError || strings.Contains(body, "127.0.0.1") {
		t.Errorf("got %d %s", answer.StatusCode, body)
	}
}

func TestPathsThatAreNoMethod(t *testing.T) {
	_, url := serve(t, unused(t), token)
	for _, path := range []string{"/", Prefix, Prefix + "/", Prefix + Prefix + rankModels, Prefix + "/lobehub.api.v1.StatsService/Nothing", Prefix + apiv1connect.HostServiceAuthenticateProcedure} {
		if answer, body := post(t, url+path, "session=ada"); answer.StatusCode != http.StatusNotFound {
			t.Errorf("%s: got %d %s", path, answer.StatusCode, body)
		}
	}
}

// Browsers use Connect below the prefix. Services in the cluster can use gRPC,
// which has no prefix and needs HTTP/2.
func TestProtocols(t *testing.T) {
	pool := testdb.Open(t, "../store/grants.sql", "lobehub_api").Service(t)
	main, url := serve(t, pool, token)
	protocols := new(http.Protocols)
	protocols.SetUnencryptedHTTP2(true)
	overHTTP2 := &http.Client{Transport: &http.Transport{Protocols: protocols}}
	for name, client := range map[string]apiv1connect.StatsServiceClient{
		"connect":     apiv1connect.NewStatsServiceClient(http.DefaultClient, url+Prefix),
		"connectJSON": apiv1connect.NewStatsServiceClient(http.DefaultClient, url+Prefix, connect.WithProtoJSON()),
		"grpcWeb":     apiv1connect.NewStatsServiceClient(http.DefaultClient, url+Prefix, connect.WithGRPCWeb()),
		"grpc":        apiv1connect.NewStatsServiceClient(overHTTP2, url, connect.WithGRPC()),
	} {
		t.Run(name, func(t *testing.T) {
			main.asked = nil
			ctx, call := connect.NewClientContext(t.Context())
			call.RequestHeader().Set("Cookie", "session=ada")
			call.RequestHeader().Set("X-Workspace-Id", "team")
			call.RequestHeader().Set("X-Something-Else", "1")
			answer, err := client.GetTokenHeatmap(ctx, &apiv1.GetTokenHeatmapRequest{})
			if err != nil {
				t.Fatal(err)
			}
			if len(answer.Days) < 366 {
				t.Errorf("got %d days", len(answer.Days))
			}
			if len(main.asked) != 1 {
				t.Fatalf("asked %d times", len(main.asked))
			}
			asked := main.asked[0]
			delete(asked.Headers, "user-agent")
			if asked.Method != "lobehub.api.v1.StatsService/GetTokenHeatmap" || len(asked.Headers) != 2 || asked.Headers["x-workspace-id"] != "team" {
				t.Errorf("asked %v", asked)
			}
		})
	}
}
