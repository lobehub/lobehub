package engine

import (
	"context"
	"encoding/base64"
	"fmt"
	"math/rand/v2"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// heavy gives a run a long history and the whole text of many files. The answers
// have encrypted reasoning, stored twice as the Responses API leaves it, which
// hardly gets shorter. Two calls with one size give the same bytes.
func heavy(materials string, size int, files []string) string {
	random := rand.NewChaCha8([32]byte{9})
	var history, texts strings.Builder
	last := `null`
	for i := 0; history.Len() < size; i++ {
		raw := make([]byte, 24<<10)
		_, _ = random.Read(raw)
		secret := base64.StdEncoding.EncodeToString(raw)
		fmt.Fprintf(&history, `{"id":"old%d","parentId":%s,"role":"user","content":"go on","createdAt":1767323040000,"updatedAt":1767323040000},`, i, last)
		fmt.Fprintf(&history, `{"id":"ans%d","parentId":"old%d","role":"assistant","model":"m","provider":"p","content":"fine","createdAt":1767323040000,"updatedAt":1767323040000,"reasoning":{"content":"","signature":%q,"responseItems":[{"type":"reasoning","id":"rs_%d","summary":[],"encrypted_content":%q}]}},`, i, i, secret, i, secret)
		last = fmt.Sprintf(`"ans%d"`, i)
	}
	for i, text := range files {
		if i > 0 {
			texts.WriteByte(',')
		}
		fmt.Fprintf(&texts, `{"fileId":"f%d","filename":"f%d.txt","content":%q}`, i, i, text)
	}
	materials = strings.Replace(materials, `"messages":[`, `"messages":[`+history.String(), 1)
	return strings.Replace(materials, `"input":{`, `"input":{"knowledge":{"fileContents":[`+texts.String()+`]},`, 1)
}

// documents are the texts of files, together of one size. Half of each is prose
// and the other half does not compress.
func documents(size int) (out []string) {
	const one = 256 << 10
	random := rand.NewChaCha8([32]byte{11})
	for range max(size/one, 2) {
		raw := make([]byte, one*3/8)
		_, _ = random.Read(raw)
		out = append(out, strings.Repeat("The quick brown fox jumps over the lazy dog.\n", one/2/45)+base64.StdEncoding.EncodeToString(raw))
	}
	return out
}

// shortest watches a lease, and returns the least time that was left of it.
func (w *world) shortest(stop <-chan struct{}) *atomic.Int64 {
	least := &atomic.Int64{}
	least.Store(int64(time.Hour))
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
			}
			if until, err := w.redis.HGet(context.Background(), state.HeadKey(w.dep, "op"), "leaseUntil").Int64(); err == nil && until > 0 {
				least.Store(min(least.Load(), int64(time.Until(time.UnixMilli(until)))))
			}
		}
	}()
	return least
}

// A run with the texts of many files and a long history starts, goes on after a
// decision, and moves to another worker. Its requests have the very bytes they
// have when Redis keeps everything, and other turns keep their leases meanwhile.
// Set GO_TEST_LARGE_MB=35,75,100 for the sizes that people have.
func TestALargeTurnFromStartToEnd(t *testing.T) {
	sizes := []int{6}
	if list := os.Getenv("GO_TEST_LARGE_MB"); list != "" {
		sizes = nil
		for _, one := range strings.Split(list, ",") {
			size, err := strconv.Atoi(one)
			if err != nil {
				t.Fatal(err)
			}
			sizes = append(sizes, size)
		}
	}
	for _, size := range sizes {
		var mu sync.Mutex
		sent := map[string][]string{}
		t.Run(fmt.Sprint(size, " MB"), func(t *testing.T) {
			var running sync.WaitGroup
			running.Add(2)
			for _, where := range []string{"in the bucket", "in Redis"} {
				t.Run(where, func(t *testing.T) {
					defer running.Done()
					w := newWorld(t)
					requests := w.large(size<<20, where == "in the bucket")
					mu.Lock()
					defer mu.Unlock()
					sent[where] = requests
				})
			}
			t.Run("beside a small one", func(t *testing.T) {
				w := newWorld(t)
				release, stop := make(chan struct{}), make(chan struct{})
				w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
					select {
					case <-release:
					case <-ctx.Done():
					}
					return says("done")(ctx, r)
				}}
				w.start(w.request())
				w.engine()
				least := w.shortest(stop)
				running.Wait()
				close(stop)
				close(release)
				w.finished("done", "done")
				w.equal(len(w.requests), 1)
				if left := time.Duration(least.Load()); left < state.Lease/4 {
					t.Errorf("a lease of a small turn had only %s left", left)
				}
			})
		})
		if t.Failed() {
			return
		}
		a, b := sent["in the bucket"], sent["in Redis"]
		if len(a) != 3 || len(b) != 3 {
			t.Fatal(len(a), "and", len(b), "requests")
		}
		for i := range a {
			if a[i] != b[i] {
				at := 0
				for at < min(len(a[i]), len(b[i])) && a[i][at] == b[i][at] {
					at++
				}
				t.Errorf("request %d differs at %d: %.200q and %.200q", i, at, a[i][max(0, at-50):], b[i][max(0, at-50):])
			}
		}
	}
}

// large runs a turn whose content has this size, and returns its requests.
func (w *world) large(size int, inBucket bool) (sent []string) {
	b := newBucket()
	if inBucket {
		w.objects = b
	}
	started := make(chan struct{})
	w.replies = []reply{says("", `remove {}`), func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	w.tools["remove"] = gives("removed")
	const card = `{"id":"m","providerId":"p","contextWindowTokens":1000000000}`
	files := documents(size / 2)
	r := w.request()
	plain := r.Context.MaterialsJson
	r.Route.CardJson = card
	r.Context.MaterialsJson = heavy(plain, size/2, files)
	w.start(r)
	objects := len(b.objects)
	_, kill := w.engine()
	asked := within(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)

	// One of the files changed while the person decided.
	files[1] = "It says something else now."
	next := &agentruntimev1.Plan{Toolset: r.Toolset, Route: r.Route, MaterialsJson: strings.Replace(heavy(plain, 0, files), "Be brief.", "Be loud.", 1)}
	w.signal("d", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{
		Kind: "approve", ToolMessageId: asked.GetToolMessageIds()[0], ResolutionId: "r", Plan: next, Approval: &agentruntimev1.Approval{Mode: "headless"},
	}}})
	select {
	case <-started:
	case <-time.After(5 * time.Minute):
		w.t.Fatal("no second request")
	}
	b.mu.Lock()
	more := len(b.objects) - objects
	b.mu.Unlock()
	kill()
	w.die()
	w.engine()
	for end := time.Now().Add(5 * time.Minute); time.Now().Before(end) && w.read(`SELECT status FROM agent_operations WHERE id = 'op'`) == `"running"`; {
		time.Sleep(50 * time.Millisecond)
	}
	w.finished("done", "done")
	w.equal(len(w.calls), 1)
	if inBucket {
		w.equal(objects > 0, true)
		w.t.Log(objects, "objects at the start,", more, "more after the decision")
		w.until("nothing in the bucket", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.objects) == 0 })
	}
	for i, r := range w.requests {
		body := string(js.Stringify(r.Payload))
		// Inside of a JSON string, without its quotes. A long file is only begun.
		quoted := func(text string) string { return strings.Trim(string(js.Stringify(text)), `"`) }
		w.equal(strings.Contains(body, quoted(files[0][:200])), true)
		w.equal(strings.Contains(body, quoted(files[1])), i > 0)
		sent = append(sent, body)
	}
	return sent
}

// within waits for an event for as long as a large turn may need.
func within[T any](w *world, kind func(*agentruntimev1.TurnEvent) *T) *T {
	w.t.Helper()
	for end := time.Now().Add(5 * time.Minute); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		w.mu.Lock()
		for _, e := range w.events {
			if found := kind(e); found != nil {
				w.mu.Unlock()
				return found
			}
		}
		w.mu.Unlock()
	}
	w.t.Fatal("no such event")
	return nil
}
