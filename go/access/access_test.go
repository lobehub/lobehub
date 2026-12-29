package access

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/lobehub/lobehub/go/caller"
	accessv1 "github.com/lobehub/lobehub/go/gen/lobehub/access/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/access/v1/accessv1connect"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
)

var table = Table{
	GetAccessTable:                       {AnyService},
	"lobehub.loop.v1.TurnService/Start":  {"lobehub"},
	"lobehub.loop.v1.TurnService/Purge":  {},
	"GET /internal/v1/route":             {"agent-runtime", "lobehub"},
	"POST /internal/v1/turns/{id}/close": {"agent-runtime"},
	ForwardedLogins:                      {"lobehub"},
}

func TestOnlyWhatTheTableAllowsGetsThrough(t *testing.T) {
	registry := prometheus.NewRegistry()
	reached := 0
	door := Door{Transport: "mtls", Caller: func(r *http.Request) string { return r.Header.Get("Caller") }, RefusedHeader: "Refused"}
	handler := table.Guard(door, NewRequests(registry), http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		reached++
		if got := caller.Name(r.Context()); got != r.Header.Get("Caller") {
			t.Errorf("the handler is told that %q calls", got)
		}
	}))
	for _, test := range []struct {
		caller, request string
		status          int
		method          string
	}{
		{"lobehub", "POST /lobehub.loop.v1.TurnService/Start", 200, "lobehub.loop.v1.TurnService/Start"},
		{"agent-runtime", "POST /lobehub.loop.v1.TurnService/Start", 403, "lobehub.loop.v1.TurnService/Start"},
		{"", "POST /lobehub.loop.v1.TurnService/Start", 401, "lobehub.loop.v1.TurnService/Start"},
		{"lobehub", "POST /lobehub.loop.v1.TurnService/Purge", 403, "lobehub.loop.v1.TurnService/Purge"},
		{"lobehub", "POST /lobehub.loop.v1.TurnService/Signal", 404, "unknown"},
		{"lobehub", "POST /lobehub.loop.v1.TurnService/Start/more", 404, "unknown"},
		{"lobehub", "POST //lobehub.loop.v1.TurnService/Start", 404, "unknown"},
		{"lobehub", "POST /lobehub.loop.v1.TurnService/x/../Start", 404, "unknown"},
		{"agent-runtime", "GET /internal/v1/route", 200, "GET /internal/v1/route"},
		{"agent-runtime", "POST /internal/v1/route", 404, "unknown"},
		{"agent-runtime", "POST /internal/v1/turns/a/close", 200, "POST /internal/v1/turns/{id}/close"},
		{"", "GET /made-up", 401, "unknown"},
		{"lobehub", "GET /oidc/auth/some-id", 200, ForwardedLogins},
		{"lobehub", "DELETE /oidc/reg/some-client", 200, ForwardedLogins},
		{"agent-runtime", "GET /oidc/jwks", 403, ForwardedLogins},
		{"lobehub", "GET /oidc", 404, "unknown"},
		{"lobehub", "GET /oidc/../internal/v1/route", 404, "unknown"},
		// Also one that the table does not name.
		{"operator", "POST /lobehub.internal.v1.AccessService/GetAccessTable", 200, GetAccessTable},
		{"", "POST /lobehub.internal.v1.AccessService/GetAccessTable", 401, GetAccessTable},
	} {
		method, path, _ := strings.Cut(test.request, " ")
		r := httptest.NewRequest(method, "http://worker.test"+path, nil)
		r.Header.Set("Caller", test.caller)
		before := count(t, registry, test.caller, test.method, test.status == 200)
		reached = 0
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != test.status || (reached == 1) != (test.status == 200) {
			t.Errorf("%s by %q: %d, reached %d times", test.request, test.caller, w.Code, reached)
		}
		if got := w.Header().Get("Refused") != ""; got != (w.Code == 401 || w.Code == 403) {
			t.Errorf("%s by %q: %d, marked as a refusal: %v", test.request, test.caller, w.Code, got)
		}
		if after := count(t, registry, test.caller, test.method, test.status == 200); after != before+1 {
			t.Errorf("%s by %q was not counted as %s", test.request, test.caller, test.method)
		}
	}
}

func count(t *testing.T, registry *prometheus.Registry, caller, method string, accepted bool) float64 {
	t.Helper()
	outcome := map[bool]string{true: "accepted", false: "refused"}[accepted]
	families, err := registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, family := range families {
		for _, it := range family.GetMetric() {
			labels := map[string]string{}
			for _, label := range it.GetLabel() {
				labels[label.GetName()] = label.GetValue()
			}
			if fmt.Sprint(labels) == fmt.Sprint(map[string]string{"transport": "mtls", "caller": caller, "method": method, "outcome": outcome}) {
				return it.GetCounter().GetValue()
			}
		}
	}
	return 0
}

func TestATableCannotOpenMore(t *testing.T) {
	for method, callers := range map[string][]string{
		"lobehub.loop.v1.TurnService/Start": {AnyService},
		ForwardedLogins:                     {AnyService},
		"lobehub.loop.v1.TurnService/*":     {"lobehub"},
		"/internal/*":                       {"lobehub"},
		"GET /oidc/*":                       {"lobehub"},
	} {
		func() {
			defer func() {
				if got := recover(); got == nil || !strings.Contains(fmt.Sprint(got), method) {
					t.Errorf("%s: %v", method, got)
				}
			}()
			Table{method: callers}.Guard(Door{}, nil, nil)
		}()
	}
}

func TestTheTableHasALineForEveryMethod(t *testing.T) {
	mux := http.NewServeMux()
	path, handler := table.Handler(Service{})
	mux.Handle(path, handler)
	mux.Handle(oidcv1connect.NewGrantServiceHandler(oidcv1connect.UnimplementedGrantServiceHandler{}))
	mux.HandleFunc("/lobehub.cloud/wait", func(http.ResponseWriter, *http.Request) {})
	const grants = "lobehub.oidc.v1.GrantService/"
	complete := Table{
		GetAccessTable: {AnyService}, grants + "ListGrants": {}, grants + "RevokeGrant": {}, grants + "RevokeUser": {},
		"lobehub.cloud/wait": {}, "GET /internal/v1/route": {}, ForwardedLogins: {},
	}
	if err := complete.Check(mux); err != nil {
		t.Error(err)
	}

	missing := maps.Clone(complete)
	delete(missing, grants+"RevokeUser")
	if err := missing.Check(mux); err == nil || !strings.Contains(err.Error(), grants+"RevokeUser") {
		t.Errorf("a method without a line: %v", err)
	}
	for _, line := range []string{grants + "RevokeEverything", "lobehub.oidc.v1.TokenService/IssueToken", "lobehub.cloud/other"} {
		more := maps.Clone(complete)
		more[line] = nil
		if err := more.Check(mux); err == nil || !strings.Contains(err.Error(), line) {
			t.Errorf("the line %s without a method: %v", line, err)
		}
	}
}

func TestTheTableSaysWhoMayAskForWhichToken(t *testing.T) {
	tokens := map[string][]string{"device": {"agent-runtime", "lobehub"}, "account": {"market"}}
	path, handler := Table{issueToken: {"lobehub"}, GetAccessTable: {AnyService}}.Handler(Service{TokenTypes: tokens})
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}"))
	r.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(w, r)
	var got struct {
		Rules []struct {
			Method     string
			TokenTypes []struct {
				Type    string
				Callers []string
			}
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if text, want := fmt.Sprint(got.Rules), "[{"+GetAccessTable+" []} {"+issueToken+" [{account [market]} {device [agent-runtime lobehub]}]}]"; text != want {
		t.Errorf("got %s, want %s", text, want)
	}
}

func TestTheTableIsReturnedAsItIs(t *testing.T) {
	path, handler := table.Handler(Service{Name: "agent-runtime", Environment: "staging", Version: "1.2.3"})
	mux := http.NewServeMux()
	mux.Handle(path, handler)
	s := httptest.NewServer(mux)
	defer s.Close()

	got, err := accessv1connect.NewAccessServiceClient(http.DefaultClient, s.URL).GetAccessTable(t.Context(), &accessv1.GetAccessTableRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if got.GetService() != "agent-runtime" || got.GetEnvironment() != "staging" || got.GetVersion() != "1.2.3" {
		t.Errorf("got %v", got)
	}
	var lines []string
	for _, it := range got.GetRules() {
		lines = append(lines, fmt.Sprintf("%s %v %v", it.GetMethod(), it.GetCallers(), it.GetAnyService()))
	}
	if want := `/oidc/* [lobehub] false
GET /internal/v1/route [agent-runtime lobehub] false
POST /internal/v1/turns/{id}/close [agent-runtime] false
lobehub.internal.v1.AccessService/GetAccessTable [] true
lobehub.loop.v1.TurnService/Purge [] false
lobehub.loop.v1.TurnService/Start [lobehub] false`; strings.Join(lines, "\n") != want {
		t.Errorf("got\n%s", strings.Join(lines, "\n"))
	}

	// What curl sends.
	answer, err := http.Post(s.URL+"/lobehub.internal.v1.AccessService/GetAccessTable", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = answer.Body.Close() }()
	if body, _ := io.ReadAll(answer.Body); answer.StatusCode != 200 || !strings.Contains(string(body), `"service":"agent-runtime"`) {
		t.Errorf("got %d %s", answer.StatusCode, body)
	}
}
