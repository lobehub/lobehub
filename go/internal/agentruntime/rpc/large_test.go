package rpc

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
)

// The longest conversations arrive as they are sent, and LobeHub Server refuses
// the same ones as this.
func TestTheLargestStart(t *testing.T) {
	w := newWorld(t)
	s := w.side("a", func(c *Config) { c.MostStart = MostStart })
	r := request()
	raw := make([]byte, 50<<20)
	random := rand.NewChaCha8([32]byte{1})
	_, _ = random.Read(raw)
	r.Context = &agentruntimev1.TurnContext{MaterialsJson: `{"input":"` + hex.EncodeToString(raw) + `"}`}
	want := sha256.Sum256([]byte(r.Context.MaterialsJson))
	first, err := s.start(r)
	w.ok(err)
	w.equal(first, "duplicate=false need=false")
	again, err := s.start(r)
	w.ok(err)
	w.equal(again, "duplicate=true need=false")
	claim, _, err := s.Ledger.Next(t.Context(), state.Room{})
	w.ok(err)
	w.ok(claim.Open(t.Context()))
	content := &agentruntimev1.StartRequest{}
	w.ok(proto.Unmarshal(claim.Parts[state.ContentPart], content))
	if got := sha256.Sum256([]byte(content.GetContext().GetMaterialsJson())); got != want {
		t.Fatal("changed on the way")
	}
	if len(claim.Parts[state.StartPart]) > 1000 {
		t.Fatal("the end of the turn needs", len(claim.Parts[state.StartPart]), "bytes")
	}

	other := request()
	other.TurnId, other.Context = "op2", &agentruntimev1.TurnContext{MaterialsJson: strings.Repeat("x", MostStart)}
	if code, _ := s.start(other); code != "resource_exhausted" {
		t.Fatal(code)
	}
	source, err := os.ReadFile("../../../../apps/server/src/services/goAgentRuntime/start/launch.ts")
	w.ok(err)
	if limit := regexp.MustCompile(`mostBytes = (\d+) \* 1024 \* 1024`).FindSubmatch(source); limit == nil || string(limit[1]) != "128" || MostStart != 128<<20 {
		t.Fatalf("LobeHub Server sends up to %q MiB", limit)
	}
}

// Large requests come one after the other, and small ones pass them.
func TestLargeRequestsTakeTurns(t *testing.T) {
	arrived := make(chan int, 8)
	leave := make(chan struct{})
	release := sync.OnceFunc(func() { close(leave) })
	waiting := make(chan struct{}, 8)
	take := fewLarge(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil {
			n = -1
		}
		arrived <- int(n)
		if n > light {
			<-leave
		}
	}))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = &noticed{ReadCloser: r.Body, large: func() { waiting <- struct{}{} }}
		take.ServeHTTP(w, r)
	}))
	defer server.Close()
	defer release()
	send := func(ctx context.Context, size int) {
		r, _ := http.NewRequestWithContext(ctx, http.MethodPost, server.URL, strings.NewReader(strings.Repeat("x", size)))
		if out, err := http.DefaultClient.Do(r); err == nil {
			out.Body.Close()
		}
	}
	next := func() int {
		t.Helper()
		select {
		case n := <-arrived:
			return n
		case <-time.After(10 * time.Second):
			t.Fatal("nothing arrives")
			return 0
		}
	}
	const large = light + 1<<20
	for range mostLarge {
		go send(t.Context(), large)
	}
	for range mostLarge {
		if n := next(); n != large {
			t.Fatal(n)
		}
		<-waiting
	}
	gone, cancel := context.WithCancel(t.Context())
	go send(gone, large+32<<20) // More than the connection holds.
	go send(t.Context(), large)
	for range 2 { // Who hangs up before they are here is never seen.
		select {
		case <-waiting:
		case <-time.After(10 * time.Second):
			t.Fatal("nobody waits")
		}
	}
	time.Sleep(200 * time.Millisecond)
	select {
	case n := <-arrived:
		t.Fatal("one more of", n)
	default:
	}
	send(t.Context(), 1000)
	if n := next(); n != 1000 {
		t.Fatal(n)
	}
	// Who hung up holds nobody up.
	cancel()
	release()
	left := []int{next(), next()}
	slices.Sort(left)
	if !slices.Equal(left, []int{-1, large}) {
		t.Fatal(left)
	}
}

// noticed tells when a request turns out to be a large one.
type noticed struct {
	io.ReadCloser
	read  int
	large func()
}

func (b *noticed) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if b.read <= light && b.read+n > light {
		b.large()
	}
	b.read += n
	return n, err
}
