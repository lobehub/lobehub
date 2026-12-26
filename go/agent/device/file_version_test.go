package device

import (
	"crypto/rand"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestVersionQueryScope(t *testing.T) {
	for _, valid := range []string{
		`{"api":"writeFile","args":{"path":"/docs/book"},"__loopDirectory":{"root":"/","path":"/docs"}}`,
		`{"api":"editFile","args":{"file_path":"C:\\Docs\\Note"},"__loopDirectory":{"root":"C:\\","path":"C:\\docs"}}`,
		`{"api":"writeFile","args":{"path":"\\\\server\\share\\a"},"__loopDirectory":{"root":"\\\\server\\share\\","path":"\\\\server\\share\\"}}`,
		`{"api":"moveFiles","args":{"items":[{"oldPath":"/docs/a","newPath":"/docs/b"}]},"__loopDirectory":{"root":"/docs","path":"/docs"}}`,
	} {
		q, ok := parseFileVersion([]byte(valid))
		if !ok || q.method != "getFileVersion" || len(q.params) != 3 {
			t.Fatal("valid version query rejected")
		}
	}
	const args = `{"api":"writeFile","args":{"path":"/docs/a"},"__loopDirectory":{"root":"/","path":"/docs"}}`
	for _, bad := range []string{
		strings.Replace(args, "writeFile", "readFile", 1),
		strings.Replace(args, "/docs/a", "/docs/../x", 1),
		strings.Replace(args, "/docs/a", "/docs2/a", 1),
		strings.Replace(args, "/docs/a", "a", 1),
		strings.Replace(args, "/docs/a", `/docs/a\u0000`, 1),
		strings.Replace(args, "/docs/a", "/docs/"+strings.Repeat("a", 4096), 1),
		strings.Replace(args, `"path":"/docs/a"`, `"path":"/docs/a","content":"private"`, 1),
		strings.Replace(args, `"path":"/docs/a"`, `"path":"/docs/a","path":"/docs/b"`, 1),
		strings.Replace(args, `"root":"/"`, `"root":"/other"`, 1),
		`{"api":"moveFiles","args":{"items":[]},"__loopDirectory":{"root":"/docs","path":"/docs"}}`,
		`{"api":"moveFiles","args":{"items":[{"oldPath":"/docs/a","newPath":"/tmp/b"}]},"__loopDirectory":{"root":"/docs","path":"/docs"}}`,
		`{"api":"moveFiles","args":{"items":[` + strings.Repeat(`{"oldPath":"/docs/a","newPath":"/docs/b"},`, 32) + `{"oldPath":"/docs/a","newPath":"/docs/b"}]},"__loopDirectory":{"root":"/docs","path":"/docs"}}`,
	} {
		if _, ok := parseFileVersion([]byte(bad)); ok {
			t.Fatal("accepted out-of-scope query")
		}
	}
}

func TestFileVersionRPC(t *testing.T) {
	for _, mode := range []string{"standalone", "shared", "replicated"} {
		t.Run(mode, func(t *testing.T) {
			var home, edge *fixture
			target := owner
			actor := owner.UserID
			if mode == "replicated" {
				home, edge = pair(t, nil)
			} else {
				cfg := setup(t, nil)
				if mode == "shared" {
					cfg.GrantToken = secret()
					target.WorkspaceID, actor = "space", "member"
				}
				edge = start(t, cfg)
				home = edge
			}
			const body = `{"api":"editFile","args":{"file_path":"/scope/notes"},"__loopDirectory":{"root":"/","path":"/scope"}}`
			issue := func(raw string) string {
				now := time.Now()
				c := claims{RegisteredClaims: jwt.RegisteredClaims{Issuer: issuer, Subject: actor, Audience: jwt.ClaimStrings{fileVersionAudience}, ID: rand.Text(), IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(30 * time.Second))}, DeviceID: target.DeviceID, WorkspaceID: target.WorkspaceID, BodyDigest: digest([]byte(raw))}
				if actor != target.UserID {
					c.DeviceOwnerID, c.DeviceGrantRevision = target.UserID, strings.Repeat("a", 64)
				}
				ticket, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString([]byte(home.cfg.JWTSecret))
				if err != nil {
					t.Fatal(err)
				}
				return ticket
			}
			query := "&userId=alice"
			if mode == "shared" {
				query = "&workspaceId=space"
			}
			ws := edge.dial(t, "/ws?engine=go-v1&deviceId=laptop"+query, "")
			if err := send(edge.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: edge.ticket(t, target, ""), Capabilities: json.RawMessage(`{"loopDirectoryV1":true,"loopFileVersionV1":true}`)}); err != nil {
				t.Fatal(err)
			}
			edge.read(t, ws, "auth_success")
			proof := issue(body)
			home.request(t, fileVersionPath, home.ptyTicket(t, target, target.UserID, "", body), 0, body, 401)
			home.request(t, ptyPath, proof, 0, body, 401)
			home.request(t, fileVersionPath, proof, 0, body+" ", 403)
			bad := strings.Replace(body, "editFile", "runCommand", 1)
			home.request(t, fileVersionPath, issue(bad), 0, bad, 400)
			request := func(token, reply string, want int) string {
				done := make(chan []byte, 1)
				go func() {
					defer close(done)
					done <- home.request(t, fileVersionPath, token, 0, body, want)
				}()
				got := edge.read(t, ws, "rpc_request")
				if got["method"] != fileVersionMethod || len(got["params"].(map[string]any)) != 3 {
					t.Fatal("version endpoint allowed another RPC")
				}
				if err := send(edge.ctx, ws, envelope{Type: "rpc_response", RequestID: got["requestId"].(string), Result: json.RawMessage(reply)}); err != nil {
					t.Fatal(err)
				}
				return strings.TrimSpace(string(<-done))
			}
			version := strings.Repeat("b", 64)
			value := `{"resourceVersion":"` + version + `"}`
			if out := request(proof, `{"success":true,"data":`+value+`}`, 200); out != value {
				t.Fatal("expected fingerprint only")
			}
			edge.request(t, fileVersionPath, proof, 0, body, 409)
			if out := request(issue(body), `{"success":false,"error":"private"}`, 412); strings.Contains(out, "private") {
				t.Fatal("leaked device error")
			}
			request(issue(body), `{"success":true,"data":{"resourceVersion":"`+version+`","content":"private"}}`, 412)
			if edge.Stats().Dispatches != 0 || home.Stats().Dispatches != 0 {
				t.Fatal("query created a tool invocation")
			}
		})
	}
}
