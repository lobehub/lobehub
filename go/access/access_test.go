package access

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	accessv1 "github.com/lobehub/lobehub/go/gen/lobehub/access/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/access/v1/accessv1connect"
)

var table = Table{
	GetAccessTable:                       {AnyService},
	"lobehub.loop.v1.TurnService/Start":  {"lobehub"},
	"lobehub.loop.v1.TurnService/Purge":  {},
	"GET /internal/v1/route":             {"agent-runtime", "lobehub"},
	"POST /internal/v1/turns/{id}/close": {"agent-runtime"},
}

func TestOnlyWhatTheTableAllowsGetsThrough(t *testing.T) {
	registry := prometheus.NewRegistry()
	reached := 0
	handler := table.Guard(Door{"mtls", func(r *http.Request) string { return r.Header.Get("Caller") }}, NewRequests(registry),
		http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached++ }))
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

func TestOnlyTheTableIsOpenToAnyService(t *testing.T) {
	defer func() {
		if got := recover(); got == nil || !strings.Contains(fmt.Sprint(got), "TurnService/Start") {
			t.Errorf("got %v", got)
		}
	}()
	Table{"lobehub.loop.v1.TurnService/Start": {AnyService}}.Guard(Door{}, nil, nil)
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
	if want := `GET /internal/v1/route [agent-runtime lobehub] false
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
