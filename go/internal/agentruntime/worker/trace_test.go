package worker

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/tracing/s3test"
)

// buckets are where the worker records turns and stores finished traces.
func (l *lobehub) buckets() (recordings, finished *s3test.Server) {
	recordings, finished = s3test.New(l.t, "recordings"), s3test.New(l.t, "files")
	finished.R2 = true
	env, rest := map[string]string{}, l.config.Env
	for prefix, bucket := range map[string]*s3test.Server{"AGENT_RUNTIME_S3_": recordings, "S3_": finished} {
		env[prefix+"ENDPOINT"], env[prefix+"REGION"], env[prefix+"BUCKET"], env[prefix+"ENABLE_PATH_STYLE"] = bucket.URL, "auto", bucket.Bucket, "1"
		env[prefix+"ACCESS_KEY_ID"], env[prefix+"SECRET_ACCESS_KEY"] = "id", "key"
	}
	l.config.Env = func(name string) (string, bool) {
		if value, set := env[name]; set {
			return value, true
		}
		return rest(name)
	}
	return recordings, finished
}

func recorded() *agentruntimev1.TracePolicy {
	turn := sha256.Sum256([]byte("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"))
	return &agentruntimev1.TracePolicy{Record: true, Prefix: "agent-traces/v1/" + strings.Repeat("a", 64) + "/" + hex.EncodeToString(turn[:]) + "/"}
}

// The finished trace of a turn is in the bucket of LobeHub, at the path that
// the database names, also when the worker leaves right after the turn.
func TestTheTraceOfATurn(t *testing.T) {
	l := newLobehub(t)
	recordings, finished := l.buckets()
	l.provider = func(w http.ResponseWriter, _ *http.Request) {
		send(w, `"delta":{"content":"Hello."}`, `"delta":{},"finish_reason":"stop"`)
		finish(w)
	}
	w := l.worker()
	request := l.request()
	request.Trace = recorded()
	_, err := w.client.Start(t.Context(), request)
	ok(t, err)
	l.finished()

	attach := func(events string) error {
		_, err := w.client.AttachTrace(t.Context(), &agentruntimev1.AttachTraceRequest{TurnId: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", EventId: "e", ResultJson: events})
		return err
	}
	ok(t, attach(`[{"type":"signal"}]`))
	for _, wrong := range []string{`{}`, `[1]`, `[{"type":"another"}]`} {
		if err := attach(wrong); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%s: %v", wrong, err)
		}
	}
	path := l.read(`SELECT trace_s3_key FROM agent_operations`)
	for end := time.Now().Add(15 * time.Second); len(finished.Keys(path)) == 0; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("nothing at %q, but %q", path, finished.Keys(""))
		}
	}
	w.Drain()
	select {
	case <-w.done:
	case <-time.After(15 * time.Second):
		t.Fatal("the worker did not leave")
	}
	if recordings.Count("Put", request.Trace.Prefix) == 0 {
		t.Fatal("nothing was recorded while it ran")
	}
}

func TestATraceNeedsBothBuckets(t *testing.T) {
	l := newLobehub(t)
	l.config.Env = func(name string) (string, bool) { return "x", name == "AGENT_RUNTIME_S3_BUCKET" }
	if _, err := New(l.config); err == nil {
		t.Fatal("half a configuration was accepted")
	}
}
