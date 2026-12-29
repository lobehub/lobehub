package agentgateway

import (
	"context"
	"crypto/rand"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/go-jose/go-jose/v4"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

// publicServer is a gateway with devices, reached as clients reach it.
func publicServer(t *testing.T, keys *verify.Verifier) *testServer {
	t.Helper()
	s := replica(t, Config{
		Keys: keys, ServiceToken: rand.Text() + rand.Text(), AdminToken: rand.Text() + rand.Text(), ReceiptToken: rand.Text() + rand.Text(),
		CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text(), HostURL: "http://127.0.0.1:1",
	})
	public := httptest.NewServer(s.Public())
	t.Cleanup(public.Close)
	s.url = public.URL
	return s
}

// showBrowser connects a page and returns "ready", or the code it is closed with.
func (s *testServer) showBrowser(t *testing.T, ticket string) (string, websocket.StatusCode) {
	t.Helper()
	ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?clientId=client&token="+ticket, nil)
	if err != nil {
		t.Fatal(err)
	}
	return answerOf(t, ws)
}

// showDevice does the same for a device, which is told "auth_failed" if it need
// not try again.
func (s *testServer) showDevice(t *testing.T, ticket string) (string, websocket.StatusCode) {
	t.Helper()
	ws, _, err := websocket.Dial(t.Context(), s.url+"/ws?engine=go-v1&deviceId=laptop&userId=owner&connectionId="+rand.Text(), nil)
	if err != nil {
		t.Fatal(err)
	}
	write(t, ws, map[string]string{"type": "auth", "tokenType": "jwt", "token": ticket})
	return answerOf(t, ws)
}

func answerOf(t *testing.T, ws *websocket.Conn) (string, websocket.StatusCode) {
	t.Helper()
	defer ws.CloseNow()
	ctx, stop := context.WithTimeout(t.Context(), 7*time.Second)
	defer stop()
	var got struct{ Type string }
	err := wsjson.Read(ctx, ws, &got)
	return got.Type, websocket.CloseStatus(err)
}

func TestEachEntranceTakesItsOwnTickets(t *testing.T) {
	s := publicServer(t, testticket.Keys())
	owner, device := map[string]any{"view": "owner"}, map[string]any{"device_id": "laptop"}
	if kind, code := s.showBrowser(t, testticket.Sign(t, verify.BrowserTicket, "owner", owner)); kind != "ready" {
		t.Fatal(kind, code)
	}
	if kind, code := s.showDevice(t, testticket.Sign(t, verify.DeviceTicket, "owner", device)); kind != "auth_success" {
		t.Fatal(kind, code)
	}

	// The id of a key is not a secret.
	forger := testticket.NewKey(t, "test")
	shared, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"iss": "urn:lobehub:agent-runtime", "aud": verify.BrowserTicket.Audience, "sub": "owner", "deviceId": "laptop",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
	}).SignedString([]byte(s.cfg.ServiceToken))
	if err != nil {
		t.Fatal(err)
	}
	unsigned, err := jwt.NewWithClaims(jwt.SigningMethodNone, jwt.MapClaims{
		"iss": verify.InternalIssuer, "aud": verify.BrowserTicket.Audience, "purpose": verify.BrowserTicket.Purpose, "sub": "owner", "view": "owner",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
	}).SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	with := func(base map[string]any, name string, value any) map[string]any {
		out := map[string]any{name: value}
		for k, v := range base {
			if _, set := out[k]; !set {
				out[k] = v
			}
		}
		return out
	}
	both := map[string]any{"view": "owner", "device_id": "laptop"}
	for _, entrance := range []struct {
		name  string
		kind  verify.Expect
		other verify.Expect
		ok    map[string]any
		show  func(*testing.T, string) (string, websocket.StatusCode)
		no    string
		code  websocket.StatusCode
	}{
		{"browser", verify.BrowserTicket, verify.DeviceTicket, owner, s.showBrowser, "", 4401},
		{"device", verify.DeviceTicket, verify.BrowserTicket, device, s.showDevice, "auth_failed", -1},
	} {
		kind := entrance.kind
		tickets := map[string]string{
			"the ticket of the other entrance": testticket.Sign(t, entrance.other, "owner", both),
			"another purpose":                  testticket.Sign(t, kind, "owner", with(entrance.ok, "purpose", entrance.other.Purpose)),
			"another audience":                 testticket.Sign(t, kind, "owner", with(entrance.ok, "aud", entrance.other.Audience)),
			"two audiences":                    testticket.Sign(t, kind, "owner", with(entrance.ok, "aud", []string{kind.Audience, entrance.other.Audience})),
			"another issuer":                   testticket.Sign(t, kind, "owner", with(entrance.ok, "iss", "https://lobehub.test/oidc")),
			"another key":                      forger.Sign(t, kind, "owner", entrance.ok),
			"the shared secret of before":      shared,
			"no signature":                     unsigned,
			"no subject, as services have it":  testticket.Sign(t, kind, "", with(entrance.ok, "sub", nil)),
			"an empty subject":                 testticket.Sign(t, kind, "", entrance.ok),
			"expired":                          testticket.Sign(t, kind, "owner", with(with(entrance.ok, "iat", now-60), "exp", now-1)),
			"no end":                           testticket.Sign(t, kind, "owner", with(entrance.ok, "exp", nil)),
			"no start":                         testticket.Sign(t, kind, "owner", with(entrance.ok, "iat", nil)),
			"longer than any ticket":           testticket.Sign(t, kind, "owner", with(entrance.ok, "exp", now+3600)),
			"from the future":                  testticket.Sign(t, kind, "owner", with(with(entrance.ok, "iat", now+60), "exp", now+120)),
			"a login": testticket.Sign(t, verify.Expect{Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:chat"}, "owner",
				map[string]any{"purpose": nil, "client_id": "lobehub-desktop", "exp": now + 600}),
			"a sandbox": testticket.Sign(t, verify.Expect{Purpose: "cli-sandbox"}, "owner", map[string]any{"iss": nil, "aud": nil, "exp": now + 600}),
			"a call between services": testticket.Sign(t, verify.Expect{Purpose: "lobe-internal-call"}, "",
				map[string]any{"iss": nil, "aud": nil, "sub": nil, "exp": now + 30}),
			"nothing": "",
		}
		for name, ticket := range tickets {
			t.Run(entrance.name+"/"+name, func(t *testing.T) {
				if got, code := entrance.show(t, ticket); got != entrance.no || code != entrance.code {
					t.Errorf("got %q, closed with %d", got, code)
				}
			})
		}
	}
	for name, claims := range map[string]map[string]any{
		"a visitor without a run": {"view": "visitor"},
		"a member without a run":  {"view": "workspace"},
		"a view nobody has":       {"view": "everything", "operation_id": "op1"},
		"no view":                 {"operation_id": "op1"},
		"a run with a space":      {"view": "visitor", "operation_id": "op1 op2"},
	} {
		if got, code := s.showBrowser(t, testticket.Sign(t, verify.BrowserTicket, "owner", claims)); got != "" || code != 4401 {
			t.Errorf("%s: got %q, closed with %d", name, got, code)
		}
	}
	// The ticket of a device is for one device of one user.
	for name, ticket := range map[string]string{
		"another device": testticket.Device(t, "owner", "phone"),
		"another user":   testticket.Device(t, "other", "laptop"),
		"a workspace":    testticket.Sign(t, verify.DeviceTicket, "owner", with(device, "device_workspace_id", "team")),
	} {
		if got, code := s.showDevice(t, ticket); got != "auth_failed" {
			t.Errorf("%s: got %q, closed with %d", name, got, code)
		}
	}
}

// A ticket says who somebody is. Whose run it is, the gateway knows itself.
func TestATicketOpensOnlyWhatIsTheSubjects(t *testing.T) {
	s := publicServer(t, testticket.Keys())
	private := httptest.NewServer(s.Server)
	defer private.Close()
	open := func(init Init) {
		p, err := Open(t.Context(), private.URL, s.cfg.ServiceToken, "", nil, init)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = p.Close() })
	}
	open(Init{OperationID: "mine", UserID: "owner", StreamID: "s", Epoch: 1})
	open(Init{OperationID: "shared", UserID: "visitor", Scope: "visitor", StreamID: "s", Epoch: 1})
	open(Init{OperationID: "other-share", UserID: "visitor", Scope: "visitor", StreamID: "s", Epoch: 1})
	for _, it := range []struct {
		name, ticket string
		runs         map[string]string
	}{
		{"the owner", testticket.Browser(t, "owner"), map[string]string{"mine": "resume_complete", "shared": "subscribe_failed"}},
		{"somebody else", testticket.Browser(t, "other"), map[string]string{"mine": "subscribe_failed", "shared": "subscribe_failed"}},
		{"somebody else, for this run", viewTicket(t, "other", "owner", "mine"), map[string]string{"mine": "subscribe_failed"}},
		{"the owner, for this run", viewTicket(t, "owner", "owner", "mine"), map[string]string{"mine": "resume_complete", "shared": "subscribe_failed"}},
		{"a visitor of the run", viewTicket(t, "visitor", "visitor", "shared"), map[string]string{"shared": "resume_complete", "other-share": "subscribe_failed", "mine": "subscribe_failed"}},
		{"a visitor of another run", viewTicket(t, "visitor", "visitor", "other-share"), map[string]string{"shared": "subscribe_failed"}},
		{"a visitor as the owner", viewTicket(t, "visitor", "visitor", "mine"), map[string]string{"mine": "subscribe_failed"}},
		{"another visitor", viewTicket(t, "stranger", "visitor", "shared"), map[string]string{"shared": "subscribe_failed"}},
	} {
		for run, want := range it.runs {
			t.Run(it.name+" sees "+run, func(t *testing.T) {
				ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?token="+it.ticket, nil)
				if err != nil {
					t.Fatal(err)
				}
				defer ws.CloseNow()
				read(t, ws, "ready")
				write(t, ws, request{Type: "subscribe", OperationID: run})
				got := receiveKind(t, ws, want)
				if strings.Contains(it.name, "visitor") && strings.Contains(string(encode(got)), "owner") {
					t.Fatal("a visitor learned whose agent it is", got)
				}
			})
		}
	}
}

// issuer is an OIDC service that can go away and change its key.
type issuer struct {
	mu    sync.Mutex
	set   jose.JSONWebKeySet
	down  bool
	loads int
	ahead time.Duration
}

func (i *issuer) keys() *verify.Verifier {
	return verify.NewAt(func(context.Context) (jose.JSONWebKeySet, error) {
		i.mu.Lock()
		defer i.mu.Unlock()
		if i.loads++; i.down {
			return jose.JSONWebKeySet{}, errors.New("the service does not answer")
		}
		return i.set, nil
	}, func() time.Time {
		i.mu.Lock()
		defer i.mu.Unlock()
		return time.Now().Add(i.ahead)
	})
}

// later changes the service after some time.
func (i *issuer) later(by time.Duration, change func()) {
	i.mu.Lock()
	defer i.mu.Unlock()
	i.ahead += by
	change()
}

func (i *issuer) loaded() int {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.loads
}

func TestTicketsWhileTheIssuerIsAwayOrChangesItsKey(t *testing.T) {
	first, second := testticket.NewKey(t, "first"), testticket.NewKey(t, "second")
	service := &issuer{down: true, set: first.Public()}
	s := publicServer(t, service.keys())
	sign := func(key testticket.Key, kind verify.Expect) string {
		service.mu.Lock()
		now := time.Now().Add(service.ahead)
		service.mu.Unlock()
		return key.Sign(t, kind, "owner", map[string]any{
			"view": "owner", "device_id": "laptop", "iat": now.Unix(), "exp": now.Add(time.Minute).Unix(),
		})
	}
	const again = websocket.StatusTryAgainLater
	check := func(step string, key testticket.Key, page string, pageCode websocket.StatusCode, device string, deviceCode websocket.StatusCode) {
		t.Helper()
		if got, code := s.showBrowser(t, sign(key, verify.BrowserTicket)); got != page || code != pageCode {
			t.Errorf("%s: the page got %q, closed with %d", step, got, code)
		}
		if got, code := s.showDevice(t, sign(key, verify.DeviceTicket)); got != device || code != deviceCode {
			t.Errorf("%s: the device got %q, closed with %d", step, got, code)
		}
	}
	accepted := func(step string, key testticket.Key) {
		t.Helper()
		check(step, key, "ready", -1, "auth_success", -1)
	}
	refused := func(step string, key testticket.Key) {
		t.Helper()
		check(step, key, "", 4401, "auth_failed", -1)
	}
	unsure := func(step string, key testticket.Key) {
		t.Helper()
		check(step, key, "", again, "", again)
	}

	// Nobody gets in without keys, and nobody is sent away for good.
	unsure("before the first keys", first)
	unsure("a forged one before the first keys", second)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, s.url+"/agent-runtime/v1/devices/laptop/sessions", strings.NewReader(`{"version":1}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+sign(first, verify.DeviceTicket))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusServiceUnavailable || res.Header.Get("Retry-After") == "" {
		t.Errorf("a native device got %d", res.StatusCode)
	}
	if n := service.loaded(); n != 1 {
		t.Errorf("%d loads for five clients", n)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if w.Code != http.StatusOK {
		t.Error("the workers cannot publish without the keys")
	}

	service.later(16*time.Second, func() { service.down = false })
	accepted("the service is back", first)
	refused("a key nobody has published", second)

	// The new key is published before it signs.
	service.later(16*time.Second, func() { service.set = jose.JSONWebKeySet{Keys: append(first.Public().Keys, second.Public().Keys...)} })
	accepted("the next key", second)
	accepted("the key of before", first)

	service.later(11*time.Minute, func() { service.down = true })
	accepted("a known key while the service is away", second)
	loads, unknown := service.loaded(), testticket.NewKey(t, "unknown")
	for range 20 {
		if got, code := s.showBrowser(t, sign(unknown, verify.BrowserTicket)); got != "" || code != again {
			t.Fatalf("an unknown key while the service is away: got %q, closed with %d", got, code)
		}
	}
	if n := service.loaded(); n != loads {
		t.Errorf("unknown keys loaded %d times", n-loads)
	}
	accepted("a known key after unknown ones", first)

	service.later(16*time.Second, func() { service.down, service.set = false, second.Public() })
	refused("a key that was withdrawn", first)
	accepted("the key that is left", second)
}

func TestThePublicAddressHasNothingInternal(t *testing.T) {
	s := publicServer(t, testticket.Keys())
	private := httptest.NewServer(s.Server)
	defer private.Close()
	status := func(base, line, token string) int {
		t.Helper()
		method, path, _ := strings.Cut(line, " ")
		req, err := http.NewRequestWithContext(t.Context(), method, base+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	for line, token := range map[string]string{
		"GET /internal/v1/publish":                    s.cfg.ServiceToken,
		"GET /internal/v1/route":                      s.cfg.ServiceToken,
		"POST /internal/v1/revoke":                    s.cfg.ServiceToken,
		"GET /internal/v1/device":                     s.cfg.ServiceToken,
		"POST /internal/v1/devices/presence":          s.cfg.ServiceToken,
		"GET /internal/v1/admin/stats":                s.cfg.AdminToken,
		"GET /internal/v1/admin/operations":           s.cfg.AdminToken,
		"POST /internal/v1/admin/operations/a/ticket": s.cfg.AdminToken,
		"GET /internal/v1/admin/devices":              s.cfg.AdminToken,
		// The main server sends these.
		"POST /agent-runtime/v1/terminal-rpc": testticket.Sign(t, verify.TerminalRPCTicket, "owner", map[string]any{"device_id": "laptop", "body_digest": strings.Repeat("a", 64)}),
		"POST /agent-runtime/v1/file-version": testticket.Sign(t, verify.FileVersionTicket, "owner", map[string]any{"device_id": "laptop", "body_digest": strings.Repeat("a", 64)}),
		"GET /healthz":                        "",
		"GET /readyz":                         "",
	} {
		if code := status(s.url, line, token); code != http.StatusNotFound {
			t.Errorf("%s has status %d at the public address", line, code)
		}
		if code := status(private.URL, line, token); code == http.StatusNotFound && !strings.HasSuffix(line, "/ticket") {
			t.Errorf("%s does not exist, so this tests nothing", line)
		}
	}
	for _, line := range []string{
		"GET /v2/ws", "GET /ws", "POST /agent-runtime/v1/devices/a/sessions", "GET /agent-runtime/v1/devices/a/tasks", "POST /agent-runtime/v1/devices/a/heartbeat",
		"POST /agent-runtime/v1/devices/a/progress", "POST /agent-runtime/v1/devices/a/receipt", "POST /api/exec/open", "GET /agent-runtime/v1/terminals/a",
	} {
		if public, internal := status(s.url, line, ""), status(private.URL, line, ""); public != internal || public == http.StatusNotFound {
			t.Errorf("%s has status %d at the public address, else %d", line, public, internal)
		}
	}
	for _, path := range []string{"/ws/../internal/v1/route", "//internal/v1/route", "/v2/ws/../../internal/v1/route"} {
		if code := status(s.url, "GET "+path, s.cfg.ServiceToken); code == http.StatusOK {
			t.Errorf("%s leads inside", path)
		}
	}
}
