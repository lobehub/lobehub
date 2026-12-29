package server_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/access"
	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	accessv1 "github.com/lobehub/lobehub/go/gen/lobehub/access/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/access/v1/accessv1connect"
	"github.com/lobehub/lobehub/go/gen/lobehub/loop/v1/loopv1connect"
	"github.com/lobehub/lobehub/go/mtls/mtlstest"
	"github.com/lobehub/lobehub/go/server"
)

// TestEveryMethodForEveryCaller asks both ports the same: the table is what the
// running service does, whichever way a caller proves who it is.
func TestEveryMethodForEveryCaller(t *testing.T) {
	names := []string{"lobehub", "agent-runtime", "agent-runtime-gateway", "market", "operator"}
	ca, dir := mtlstest.NewCA(t), t.TempDir()
	mtlstest.Write(t, dir, ca.Production(t, "oidc"), ca)
	tokenOf := func(name string) string { return name + strings.Repeat("-", 32) }
	var tokens []string
	for _, name := range names {
		tokens = append(tokens, name+"="+tokenOf(name))
	}
	db := open(t)
	env := environment(db.URL)
	env["INTERNAL_TLS_DIR"], env["OIDC_SERVICE_TOKENS"] = dir, strings.Join(tokens, ",")
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	handlers, err := server.New(business.Default(), config, db.Service(t))
	if err != nil {
		t.Fatal(err)
	}
	withTokens, withCertificates := httptest.NewServer(handlers.Internal), serveCertified(t, handlers)
	defer withTokens.Close()

	clients := map[string]*http.Client{}
	for _, name := range names {
		clients[name] = certified(t, ca.Production(t, name), ca)
	}
	table, err := accessv1connect.NewAccessServiceClient(clients["operator"], withCertificates).GetAccessTable(t.Context(), &accessv1.GetAccessTableRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if table.GetService() != "oidc" || table.GetEnvironment() != "production" {
		t.Errorf("got %s of %s", table.GetService(), table.GetEnvironment())
	}

	const forwarded = "GET /.well-known/oauth-protected-resource/api/v1"
	listed := map[string]*accessv1.AccessRule{}
	for _, rule := range table.GetRules() {
		listed[rule.GetMethod()] = rule
		method, path := http.MethodPost, "/"+rule.GetMethod()
		if rule.GetMethod() == access.ForwardedLogins {
			method, path = http.MethodGet, "/oidc/jwks"
		} else if verb, rest, ok := strings.Cut(rule.GetMethod(), " "); ok {
			method, path = verb, rest
		}
		for _, name := range append(names, "") {
			want := name != "" && (rule.GetAnyService() || slices.Contains(rule.GetCallers(), name))
			for transport, address := range map[string]string{"tokens": withTokens.URL, "certificates": withCertificates} {
				client := http.DefaultClient
				if transport == "certificates" {
					// Without a certificate there is no connection.
					if client = clients[name]; client == nil {
						continue
					}
				}
				// The body is not valid, so an RPC that is let in changes nothing.
				r, _ := http.NewRequest(method, address+path, strings.NewReader("not json"))
				r.Header.Set("Content-Type", "application/json")
				if transport == "tokens" && name != "" {
					r.Header.Set(caller.CredentialHeader, tokenOf(name))
					if strings.HasPrefix(path, "/lobehub.") {
						r.Header.Del(caller.CredentialHeader)
						r.Header.Set("Authorization", "Bearer "+tokenOf(name))
					}
				}
				answer, err := client.Do(r)
				if err != nil {
					t.Fatal(err)
				}
				_, _ = io.Copy(io.Discard, answer.Body)
				_ = answer.Body.Close()
				if refused := answer.Header.Get(caller.RefusedHeader) != ""; refused == want {
					t.Errorf("%s by %q with %s: %d, want it let in: %v", rule.GetMethod(), name, transport, answer.StatusCode, want)
				}
			}
		}
	}

	for method, want := range map[string]string{
		access.GetAccessTable:  "",
		access.ForwardedLogins: "lobehub",
		forwarded:              "lobehub",
		"GET /oauth/connector/client-metadata.json":    "lobehub",
		"lobehub.oidc.v1.GrantService/RevokeUser":      "lobehub",
		"lobehub.oidc.v1.TokenService/IssueToken":      "lobehub",
		"lobehub.oidc.v1.TokenService/GetInternalKeys": "lobehub agent-runtime-gateway",
		"lobehub.oidc.v1.TokenService/CheckToken":      "",
	} {
		if rule := listed[method]; rule == nil || strings.Join(rule.GetCallers(), " ") != want {
			t.Errorf("%s: got %v, want %s", method, rule, want)
		}
	}
	if types := listed["lobehub.oidc.v1.TokenService/IssueToken"].GetTokenTypes(); len(types) == 0 {
		t.Error("IssueToken does not say who may ask for which type")
	}

	// Not a method, on either port.
	if code, _ := send(t, clients["lobehub"], withCertificates+"/healthz", nil); code != http.StatusNotFound {
		t.Errorf("/healthz for a certificate: %d", code)
	}
}

func TestADeploymentHasToSayWhoMayCallWhat(t *testing.T) {
	db := open(t)
	config, err := configure(environment(db.URL))
	if err != nil {
		t.Fatal(err)
	}
	pool := db.Service(t)
	addRoute := func(_ business.Deployment, mounts business.Mounts) error {
		mounts.Forwarded.HandleFunc("GET /own", func(http.ResponseWriter, *http.Request) {})
		return nil
	}
	addHandler := func(_ business.Deployment, mounts business.Mounts) error {
		mounts.Internal.HandleFunc("/lobehub.cloud/wait", func(http.ResponseWriter, *http.Request) {})
		return nil
	}
	addMethod := func(_ business.Deployment, mounts business.Mounts) error {
		mounts.Internal.Handle(loopv1connect.NewTurnServiceHandler(loopv1connect.UnimplementedTurnServiceHandler{}))
		return nil
	}
	for name, test := range map[string]struct {
		slots func(*business.Slots)
		want  string
	}{
		"replaces a line": {func(s *business.Slots) {
			s.Access = func() access.Table { return access.Table{"lobehub.oidc.v1.TokenService/IssueToken": {"market"}} }
		}, "IssueToken"},
		"a line without a method": {func(s *business.Slots) {
			s.Access = func() access.Table { return access.Table{"lobehub.cloud.v1.Service/Do": {"market"}} }
		}, "lobehub.cloud.v1.Service/Do"},
		"a line without a route": {func(s *business.Slots) {
			s.Access = func() access.Table { return access.Table{"GET /own": {"lobehub"}} }
		}, "GET /own"},
		"a route without a line":   {func(s *business.Slots) { s.Routes = addRoute }, "GET /own"},
		"a handler without a line": {func(s *business.Slots) { s.Routes = addHandler }, "lobehub.cloud/wait"},
		"a method without a line":  {func(s *business.Slots) { s.Routes = addMethod }, "TurnService/Start"},
	} {
		slots := business.Default()
		test.slots(&slots)
		if _, err := server.New(slots, config, pool); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// The token of the main service is not for what answers its clients.
func TestARouteOfADeploymentDoesNotSeeTheToken(t *testing.T) {
	config, err := configure(environment("postgres://unused"))
	if err != nil {
		t.Fatal(err)
	}
	slots := business.Default()
	slots.Access = func() access.Table { return access.Table{"GET /own": {"lobehub"}} }
	slots.Routes = func(_ business.Deployment, mounts business.Mounts) error {
		mounts.Forwarded.HandleFunc("GET /own", func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, "token "+r.Header.Get(caller.CredentialHeader))
		})
		return nil
	}
	handlers, err := server.New(slots, config, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/own", nil)
	r.Header.Set(caller.CredentialHeader, token)
	w := httptest.NewRecorder()
	handlers.Internal.ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Body.String() != "token " {
		t.Errorf("got %d %q", w.Code, w.Body)
	}
}
