package server

import (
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
	"github.com/lobehub/lobehub/go/pkg/api/internal/testoidc"
	"github.com/lobehub/lobehub/go/pkg/testdb"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

func serve(t *testing.T, pool *pgxpool.Pool) (*testoidc.Service, string) {
	t.Helper()
	oidc := testoidc.New(t)
	s := httptest.NewUnstartedServer(nil)
	s.Config = newServer(New(pool, identity.New(oidc.Client(testoidc.Token), pool), newMetrics(pool), time.Now), defaultTimeouts)
	s.Start()
	t.Cleanup(s.Close)
	return oidc, s.URL
}

func ticket(t *testing.T, oidc *testoidc.Service, user string) string {
	t.Helper()
	now := time.Now().Unix()
	return oidc.Sign(t, map[string]any{
		"iss": verify.APITicket.Issuer, "aud": verify.APITicket.Audience, "purpose": verify.APITicket.Purpose,
		"sub": user, "iat": now, "exp": now + 60,
	})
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

func post(t *testing.T, url, token string) (*http.Response, string) {
	t.Helper()
	r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url, strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Oidc-Auth", token)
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
	oidc, url := serve(t, unused(t))
	token := ticket(t, oidc, "ada")
	refused := func(name, token string, status int, code string) {
		t.Helper()
		answer, body := post(t, url+Prefix+rankModels, token)
		if answer.StatusCode != status || !strings.Contains(body, `"code":"`+code+`"`) || strings.Contains(body, "127.0.0.1") {
			t.Errorf("%s: got %d %s", name, answer.StatusCode, body)
		}
		if required := answer.Header.Get("X-Auth-Required"); (required == "true") != (status == http.StatusUnauthorized) {
			t.Errorf("%s: X-Auth-Required is %q", name, required)
		}
		if got := answer.Header.Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s: Cache-Control is %q", name, got)
		}
	}
	// Not signed out: the apps would throw the session away.
	oidc.Close()
	refused("nobody knows the keys", token, http.StatusServiceUnavailable, "unavailable")
	refused("no token", "", http.StatusUnauthorized, "unauthenticated")

	oidc, url = serve(t, unused(t))
	refused("no database", ticket(t, oidc, "ada"), http.StatusInternalServerError, "internal")
}

func TestPathsThatAreNoMethod(t *testing.T) {
	oidc, url := serve(t, unused(t))
	for _, path := range []string{"/", Prefix, Prefix + "/", Prefix + Prefix + rankModels, Prefix + "/lobehub.api.v1.StatsService/Nothing"} {
		if answer, body := post(t, url+path, ticket(t, oidc, "ada")); answer.StatusCode != http.StatusNotFound {
			t.Errorf("%s: got %d %s", path, answer.StatusCode, body)
		}
	}
}

// Browsers use Connect below the prefix. Services in the cluster can use gRPC,
// which has no prefix and needs HTTP/2.
func TestProtocols(t *testing.T) {
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
	if _, err := database.Owner.Exec(t.Context(), `INSERT INTO users (id) VALUES ('ada')`); err != nil {
		t.Fatal(err)
	}
	oidc, url := serve(t, database.Service(t))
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
			ctx, call := connect.NewClientContext(t.Context())
			call.RequestHeader().Set("Authorization", "Bearer "+ticket(t, oidc, "ada"))
			answer, err := client.GetTokenHeatmap(ctx, &apiv1.GetTokenHeatmapRequest{})
			if err != nil {
				t.Fatal(err)
			}
			if len(answer.Days) < 366 {
				t.Errorf("got %d days", len(answer.Days))
			}
		})
	}
}
