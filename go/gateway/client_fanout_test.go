package gateway

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/testpeer"
	"github.com/lobehub/lobehub/go/agent/testredis"
)

// TestProductMultiWindow drives actual app clients through both gateways.
// Authorization snapshots and atomic claim are fixtures. Real compacted
// replay, scope projection and browser dispatch run on either side of them.
func TestProductMultiWindow(t *testing.T) {
	oss := os.Getenv("LOBEHUB_CHECKOUT")
	if oss == "" {
		t.Skip("set LOBEHUB_CHECKOUT to a trusted app checkout")
	}
	script, err := filepath.Abs("testdata/windows.ts")
	if err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		mode  string
		count int
	}{{"standalone", 1}, {"standalone", 2}, {"standalone", 5}, {"replicated", 5}, {"edge", 5}} {
		t.Run(fmt.Sprint(fixture.mode, "-", fixture.count), func(t *testing.T) {
			var writer, ingress *testServer
			var endpoint, legacyTicket string
			switch fixture.mode {
			case "replicated":
				cfg := replicaConfig(t)
				writer, ingress = replica(t, cfg), replica(t, cfg)
			case "edge":
				testpeer.Fixtures(t)
				users := testpeer.NewUsers(t)
				legacyTicket = users.Token(t, "owner")
				secret := func() string { return rand.Text() + rand.Text() }
				cfg := Config{Mode: "hybrid", JWTSecret: secret(), ServiceToken: secret(), AdminToken: secret(),
					CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text(), HostURL: "http://127.0.0.1:1", ReceiptToken: secret()}
				cfg.AgentBridge = &testpeer.Start(t, testpeer.Options{Role: "agent", Users: users, TicketSecret: cfg.JWTSecret}).Config
				endpoint = strings.Replace(cfg.AgentBridge.URL, "ws", "http", 1)
				writer = replica(t, cfg)
				ingress = writer
			default:
				writer = newTestServer(t)
				ingress = writer
			}
			if endpoint == "" {
				endpoint = ingress.url
			}
			id := "op_go_0123456789abcdef0123456789abcdef"
			writer.init.OperationID = id
			p := writer.publisher(t, writer.init)

			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, "bun", "--no-env-file", script)
			cmd.Dir = oss
			cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "TEST_KEY=" + writer.cfg.JWTSecret, "TEST_OP=" + id, "TEST_URL=" + endpoint,
				"TEST_WINDOWS=" + strconv.Itoa(fixture.count), "LEGACY_ROOT=" + os.Getenv("LOBEHUB_LEGACY_CHECKOUT"), "LEGACY_TICKET=" + legacyTicket}
			cmd.Stderr = os.Stderr
			input, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err = cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if cmd.ProcessState == nil {
					cancel()
					input.Close()
					cmd.Wait()
				}
			}()
			scan := bufio.NewScanner(stdout)
			expect := func(want string) {
				t.Helper()
				if !scan.Scan() || scan.Text() != want {
					t.Fatalf("client did not reach %q, got %q (%v)", want, scan.Text(), scan.Err())
				}
			}
			envelope := func(kind string, data any) json.RawMessage {
				return encode(map[string]any{"operationId": id, "type": kind, "data": data, "timestamp": time.Now().UnixMilli(), "stepIndex": 1})
			}
			view := func(seq, version, base uint64, entity, kind, scope string, payload any) {
				t.Helper()
				key := fmt.Sprint(scope, "-", seq)
				publish(t, p, key, envelope("loop_view", viewEvent{Scope: scope, Turn: id, Generation: 1, Epoch: 1, ViewSeq: seq, EventID: key, BaseRev: base, Entity: entity, EntityVersion: version, Kind: kind, Payload: encode(payload)}))
			}
			deadline := time.Now().Add(2 * time.Minute).UnixMilli()
			card := func(seq, version uint64, action, executor, status string, result any) {
				t.Helper()
				c := map[string]any{"actionId": action, "argsDigest": strings.Repeat("a", 64), "arguments": "{}", "callId": "reused", "deadlineMs": deadline,
					"executor": executor, "name": "preview", "status": status, "target": "builtin", "version": version}
				if result != nil {
					c["result"] = result
				}
				view(seq, version, 18, action, "action.updated", "owner", c)
			}
			progress := func(seq, version, base uint64, message string) {
				t.Helper()
				view(seq, version, base, "first", "action.progress", "owner", map[string]any{"actionId": "first", "message": message})
			}
			expect("ready")
			card(1, 18, "first", "browser", "approved", nil)
			expect("claimed")
			progress(2, 9, 18, "nine")
			progress(3, 7, 18, "seven")
			card(4, 1, "second", "host", "claimed", nil)
			publish(t, p, "premature", envelope("tool_end", map[string]any{"content": "private-input"}))
			expect("away")
			card(5, 2, "second", "host", "failed", map[string]any{"success": false, "content": "failed"})
			card(6, 19, "first", "browser", "completed", map[string]any{"success": true, "content": ""})
			view(7, 19, 18, "history", "history.committed", "owner", map[string]any{"historyRev": 19, "pendingCount": 0})
			view(1, 19, 18, id, "history.committed", "workspace", map[string]any{"historyRev": 19, "private": "private-input"})
			// Cross the byte limit of each replay window during a live turn.
			for i := range 48 {
				publish(t, p, fmt.Sprint("bulk-", i), envelope("tool_progress", map[string]string{"content": strings.Repeat("x", 49152)}))
			}
			if _, err = io.WriteString(input, "resume\n"); err != nil {
				t.Fatal(err)
			}
			expect("rejoined")
			progress(8, 20, 19, "late")
			expect("committed")
			view(9, 9, 18, id, "turn.updated", "owner", map[string]string{"status": "should-never-appear"})
			expect("repaired")
			if err = p.End(ctx, "terminal", envelope("agent_runtime_end", map[string]string{"reason": "done"})); err != nil {
				t.Fatal(err)
			}
			if !scan.Scan() || !json.Valid(scan.Bytes()) {
				t.Fatal("missing client summary")
			}
			t.Log(scan.Text())
			input.Close()
			if err = cmd.Wait(); err != nil {
				t.Fatal(err)
			}
			active := func() uint64 { return writer.stats()["active_publish_streams"] + ingress.stats()["subscriptions"] }
			until := time.Now().Add(2 * time.Second)
			for active() > 0 && time.Now().Before(until) {
				time.Sleep(time.Millisecond)
			}
			if active() > 0 {
				t.Fatal("terminal left a subscription or publisher active")
			}
		})
	}
}
