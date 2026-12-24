package server_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"google.golang.org/protobuf/types/known/structpb"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/server"
	"github.com/lobehub/lobehub/go/verify"
)

func TestMetrics(t *testing.T) {
	db := open(t)
	env := environment(db.URL)
	env["OIDC_PUBLIC_ADDR"], env["OIDC_PUBLIC_URL"], env["OIDC_METRICS_ADDR"] = "127.0.0.1:0", "https://id.test", "127.0.0.1:0"
	config, err := configure(env)
	if err != nil || config.MetricsAddr != "127.0.0.1:0" {
		t.Fatalf("got %q, %v", config.MetricsAddr, err)
	}
	slots, counted := business.Default(), 0
	slots.Usage = func(context.Context, business.Usage) { counted++ }
	handlers, err := server.New(slots, config, db.Service(t))
	if err != nil {
		t.Fatal(err)
	}
	internal, public := httptest.NewServer(handlers.Internal), httptest.NewServer(handlers.Public)
	defer internal.Close()
	defer public.Close()

	if _, err := describe(t.Context(), internal.URL, token, "nobody"); err == nil {
		t.Fatal("there is no such app")
	}
	if _, err := describe(t.Context(), internal.URL, "wrong", "nobody"); err == nil {
		t.Fatal("the credential is wrong")
	}
	claims, err := structpb.NewStruct(map[string]any{"device_id": "device-1"})
	if err != nil {
		t.Fatal(err)
	}
	client := verify.Client(http.DefaultClient, internal.URL, token)
	if _, err := client.IssueToken(t.Context(), &oidcv1.IssueTokenRequest{Type: "device-exec", Subject: "user_a", Claims: claims}); err != nil {
		t.Fatal(err)
	}
	document, err := http.NewRequest(http.MethodGet, internal.URL+"/oauth/connector/client-metadata.json", nil)
	if err != nil {
		t.Fatal(err)
	}
	document.Header.Set(caller.CredentialHeader, token)
	if answer, err := http.DefaultClient.Do(document); err != nil || answer.StatusCode != http.StatusOK {
		t.Fatalf("got %v, %v", answer, err)
	}
	status(t, internal.URL+"/healthz")
	status(t, internal.URL+"/readyz")
	status(t, public.URL+"/healthz")
	// Whatever a client makes up is one route.
	for _, path := range []string{"/made-up-1", "/made-up-2", "/.well-known/openid-configuration"} {
		status(t, public.URL+path)
	}
	answer, err := http.PostForm(public.URL+"/token", url.Values{"grant_type": {"made-up"}, "client_id": {"made-up"}})
	if err != nil {
		t.Fatal(err)
	}
	_ = answer.Body.Close()

	w := httptest.NewRecorder()
	handlers.Metrics.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	raw, _ := io.ReadAll(w.Body)
	text := string(raw)
	for _, want := range []string{
		`http_request_duration_seconds_count{code="404",port="internal",route="/lobehub.oidc.v1.InteractionService/DescribeClient"} 1`,
		`http_request_duration_seconds_count{code="401",port="internal",route="other"} 1`,
		`http_request_duration_seconds_count{code="200",port="internal",route="GET /oauth/connector/client-metadata.json"} 1`,
		`http_request_duration_seconds_count{code="404",port="public",route="other"} 2`,
		`http_request_duration_seconds_count{code="200",port="public",route="discovery"} 1`,
		`http_request_duration_seconds_count{code="401",port="public",route="token"} 1`,
		`http_requests_in_flight{port="public"} 0`,
		`tokens_total{kind="internal-token",type="device-exec"} 1`,
	} {
		if !strings.Contains(text, "\nlobehub_oidc_"+want+"\n") {
			t.Errorf("no %s in\n%s", want, strings.Join(regexp.MustCompile(`(?m)^lobehub_oidc_(.*_count|tokens|http_requests).*$`).FindAllString(text, -1), "\n"))
		}
	}
	for _, name := range []string{"lobehub_oidc_db_connections_max", "lobehub_oidc_db_acquire_waits_total", "go_goroutines"} {
		if !strings.Contains(text, "\n"+name+" ") {
			t.Errorf("no %s", name)
		}
	}
	if strings.Contains(text, "made-up") || strings.Contains(text, "healthz") {
		t.Error("a label has a value of the client, or a probe is measured")
	}
	if counted != 1 {
		t.Errorf("the slot was called %d times", counted)
	}
}
