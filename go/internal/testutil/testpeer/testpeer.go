// Package testpeer runs a gateway Worker of LobeHub on this machine, for tests
// that need the real peer of a bridge. It never uses the deployment
// configuration, secrets or routes of a checkout.
package testpeer

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// Fixtures is the directory that holds the checkouts `agent-gateway` and
// `device-gateway` with their dependencies installed. Without one the test is
// skipped.
func Fixtures(t *testing.T) string {
	t.Helper()
	root := os.Getenv("AGENT_RUNTIME_GATEWAY_FIXTURES")
	if root == "" {
		t.Skip("set AGENT_RUNTIME_GATEWAY_FIXTURES to a directory of trusted, installed gateway checkouts")
	}
	root, err := filepath.Abs(root)
	if err != nil {
		t.Fatal(err)
	}
	return root
}

const userKey = "users"

// Users signs the tokens that people log in with.
type Users struct{ key *rsa.PrivateKey }

func NewUsers(t *testing.T) Users {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return Users{key}
}

// Token is what the desktop app and `lh login` hold.
func (u Users) Token(t *testing.T, user string) string {
	t.Helper()
	now := time.Now()
	login := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"sub": user, "aud": "urn:lobehub:chat", "client_id": "lobehub-desktop", "scope": "openid profile",
		"iat": now.Unix(), "exp": now.Add(10 * time.Minute).Unix(),
	})
	login.Header["kid"] = userKey
	token, err := login.SignedString(u.key)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// keys are the ones of LobeHub: they sign logins, and the tickets of testticket.
func (u Users) keys() string {
	set := testticket.Default.Public()
	if u.key != nil {
		set.Keys = append(set.Keys, jose.JSONWebKey{Key: &u.key.PublicKey, KeyID: userKey, Algorithm: "RS256", Use: "sig"})
	}
	raw, _ := json.Marshal(set)
	return string(raw)
}

type Options struct {
	Role  string // agent or device
	Users Users
	// Dir keeps the storage between two starts.
	Dir string
	// Version is that of its route. The Worker has it in its code, so another one
	// than bridge.RouteVersion runs a changed copy.
	Version uint64
	// LobeHub is where the device gateway sends late results.
	LobeHub string
	// Addr is where to listen. It is a free port by default.
	Addr string
}

// Peer is a running gateway.
type Peer struct {
	bridge.Config
	// ServiceToken lets LobeHub Server call the gateway without the bridge.
	ServiceToken string
	ReceiptToken string
	Addr         string
	Stop         func()
}

func secret() string { return rand.Text() + rand.Text() }

// withVersion copies the source of a Worker and changes the version of its route.
func withVersion(t *testing.T, dir string, version uint64) string {
	t.Helper()
	root := t.TempDir()
	source := filepath.Join(root, "src")
	if err := os.CopyFS(source, os.DirFS(filepath.Join(dir, "src"))); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(dir, "node_modules"), filepath.Join(root, "node_modules")); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(source, "agentRuntimeBridge.ts")
	code, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	declaration := "export const ROUTE_VERSION = "
	old := declaration + strconv.Itoa(bridge.RouteVersion) + ";"
	if strings.Count(string(code), old) != 1 {
		t.Fatalf("the Worker at %s does not declare route version %d", dir, bridge.RouteVersion)
	}
	changed := strings.Replace(string(code), old, declaration+strconv.FormatUint(version, 10)+";", 1)
	if err = os.WriteFile(file, []byte(changed), 0o600); err != nil {
		t.Fatal(err)
	}
	return source
}

// Start runs the gateway until the test ends.
func Start(t *testing.T, o Options) *Peer {
	t.Helper()
	dir := filepath.Join(Fixtures(t), o.Role+"-gateway")
	if o.Dir == "" {
		o.Dir = t.TempDir()
	}
	if o.LobeHub == "" {
		o.LobeHub = "http://127.0.0.1:1"
	}
	if o.Addr == "" {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		o.Addr = listener.Addr().String()
		listener.Close()
	}
	source := filepath.Join(dir, "src")
	if o.Version == 0 {
		o.Version = bridge.RouteVersion
	}
	if o.Version != bridge.RouteVersion {
		source = withVersion(t, dir, o.Version)
	}
	config, err := os.ReadFile(filepath.Join(dir, "test", "agent-runtime-fixture.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Date       string          `json:"compatibility_date"`
		Objects    json.RawMessage `json:"durable_objects"`
		Migrations json.RawMessage `json:"migrations"`
	}
	if err = json.Unmarshal(config, &fixture); err != nil {
		t.Fatal(err)
	}
	peer := &Peer{
		Config:       bridge.Config{URL: "ws://" + o.Addr, Role: o.Role, Token: secret(), Version: o.Version, Idle: 250 * time.Millisecond},
		ServiceToken: secret(), ReceiptToken: secret(), Addr: o.Addr,
	}
	raw, err := json.Marshal(map[string]any{
		"name": "agent-runtime-test-" + o.Role, "main": filepath.Join(source, "index.ts"),
		"compatibility_date": fixture.Date, "durable_objects": fixture.Objects, "migrations": fixture.Migrations,
		"vars": map[string]string{
			"AGENT_RUNTIME_" + strings.ToUpper(o.Role) + "_BRIDGE_TOKEN": peer.Token,
			"SERVICE_TOKEN": peer.ServiceToken, "ADMIN_TOKEN": secret(),
			"AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN": peer.ReceiptToken, "AGENT_RUNTIME_DEVICE_RECEIPT_URL": o.LobeHub + "/api/agent/device-tool-completion",
			"LOBE_API_BASE_URL": "http://127.0.0.1:1", "JWKS_PUBLIC_KEY": o.Users.keys(),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(o.Dir, "wrangler.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(o.Addr)
	cmd := exec.Command(filepath.Join(dir, "node_modules", ".bin", "wrangler"), "dev", "--local", "--config", "wrangler.json", "--ip", "127.0.0.1", "--port", port, "--inspector-port", "0", "--log-level", "error")
	cmd.Dir = o.Dir
	cmd.Env = []string{"CI=true", "HOME=" + o.Dir, "PATH=" + os.Getenv("PATH"), "WRANGLER_SEND_METRICS=false"}
	cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	var exit error // of the process, set once it is done
	go func() { exit = cmd.Wait(); close(done) }()
	peer.Stop = func() {
		_ = cmd.Process.Signal(os.Interrupt)
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			_ = cmd.Process.Kill()
			<-done
		}
	}
	t.Cleanup(peer.Stop)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	for {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+o.Addr+"/health", nil)
		if err != nil {
			t.Fatal(err)
		}
		if response, err := http.DefaultClient.Do(request); err == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return peer
			}
		}
		select {
		case <-ctx.Done():
			t.Fatalf("the %s gateway did not become ready", o.Role)
		case <-done:
			t.Fatalf("the %s gateway stopped: %v", o.Role, exit)
		case <-time.After(100 * time.Millisecond):
		}
	}
}
