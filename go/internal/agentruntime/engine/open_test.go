package engine

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"math/rand/v2"
	"strings"
	"sync"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// bucket is an object store that can fail.
type bucket struct {
	mu      sync.Mutex
	objects map[string][]byte
	// down names the operations that fail, tried counts all of them.
	down  string
	tried map[string]int
}

func newBucket() *bucket { return &bucket{objects: map[string][]byte{}, tried: map[string]int{}} }

func (b *bucket) breaks(operations string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.down = operations
}

func (b *bucket) count(operation string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.tried[operation]
}

func (b *bucket) try(operation string) error {
	b.tried[operation]++
	if strings.Contains(b.down, operation) {
		return errors.New("the object store does not answer")
	}
	return nil
}

func (b *bucket) Put(_ context.Context, name string, body []byte) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.try("put"); err != nil {
		return err
	}
	b.objects[name] = bytes.Clone(body)
	return nil
}

func (b *bucket) Get(_ context.Context, name string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.try("get"); err != nil {
		return nil, err
	}
	if b.objects[name] == nil {
		return nil, fmt.Errorf("%w: no object", state.ErrGone)
	}
	return bytes.Clone(b.objects[name]), nil
}

func (b *bucket) Delete(_ context.Context, prefix string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.try("delete"); err != nil {
		return err
	}
	for name := range b.objects {
		if strings.HasPrefix(name, prefix) {
			delete(b.objects, name)
		}
	}
	return nil
}

// dense is text that hardly gets shorter.
func dense(size int) string {
	raw := make([]byte, size/2)
	random := rand.NewChaCha8([32]byte{7})
	_, _ = random.Read(raw)
	return hex.EncodeToString(raw)
}

// much is a request with a long history.
func (w *world) much() *agentruntimev1.StartRequest {
	r := w.request()
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"content":"hi"`, `"content":"hi `+dense(5<<20)+`"`, 1)
	return r
}

func TestAReadThatFailsIsNoCrash(t *testing.T) {
	w, b := newWorld(t), newBucket()
	w.objects = b
	w.replies = []reply{says("done")}
	w.start(w.much())
	w.equal(len(b.objects), 1)
	b.breaks("get")
	w.engine()
	w.until("a second try", func() bool { return b.count("get") >= 2 })
	w.equal(w.number("agent_runtime_worker_break_offs_total", `cause="unreadable"`) >= 1, true)
	w.equal(w.number("agent_runtime_worker_break_offs_total", `cause="error"`), 0.0)
	view, err := w.ledger("").Inspect(context.Background(), "op")
	w.ok(err)
	w.equal(fmt.Sprint(view.Phase, len(w.requests)), "running0")
	crashes, _ := w.redis.HGet(context.Background(), state.HeadKey(w.dep, "op"), "crashes").Int()
	w.equal(crashes, 0)
	b.breaks("")
	w.finished("done", "done")
	w.equal(strings.Contains(w.sent(0), dense(5<<20)), true)
	w.until("nothing in the bucket", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.objects) == 0 })
}

// Nothing that ends a turn waits for the object store.
func TestAnEndDoesNotNeedTheObjectStore(t *testing.T) {
	stop := &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}}
	t.Run("the user stops it", func(t *testing.T) {
		w, b := newWorld(t), newBucket()
		w.objects = b
		w.replies = []reply{says("never")}
		w.start(w.much())
		b.breaks("get delete")
		w.engine()
		// It waits for a long time between two tries by then.
		w.until("a third try", func() bool { return b.count("get") >= 3 })
		w.signal("stop", stop)
		began := time.Now()
		w.finished("interrupted", "interrupted")
		if took := time.Since(began); took > 3*time.Second {
			t.Fatal("the stop took", took)
		}
		w.equal(len(w.requests), 0)
	})
	t.Run("its worker dies after it was stopped", func(t *testing.T) {
		scenario := func(t *testing.T, cut int) (before, after int) {
			w, b := newWorld(t), newBucket()
			w.objects = b
			asked := make(chan struct{})
			w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
				close(asked)
				<-ctx.Done()
				return nil, ctx.Err()
			}}
			w.start(w.much())
			w.engine()
			<-asked
			b.breaks("get delete")
			w.mu.Lock()
			before = w.changes
			if cut > 0 {
				w.cut, w.revive = before+cut, true
			}
			w.mu.Unlock()
			w.signal("stop", stop)
			began := time.Now()
			w.finished("interrupted", "interrupted")
			if took := time.Since(began); took > 5*time.Second {
				t.Fatal("the stop took", took)
			}
			w.mu.Lock()
			defer w.mu.Unlock()
			return before, w.changes
		}
		before, after := scenario(t, 0)
		if after-before < 2 {
			t.Fatal("nothing was written after the stop")
		}
		for cut := 1; cut <= after-before; cut++ {
			t.Run(fmt.Sprint(cut), func(t *testing.T) { scenario(t, cut) })
		}
	})
	t.Run("a stop was saved with a state that is gone", func(t *testing.T) {
		w, b := newWorld(t), newBucket()
		w.objects = b
		w.replies = []reply{says("never")}
		w.start(w.much())
		claim, err := w.ledger("").Take(context.Background(), "op")
		w.ok(err)
		w.ok(claim.Open(context.Background()))
		w.ok(claim.Save(context.Background(), state.Change{Set: map[string][]byte{statePart: []byte(dense(5 << 20))}}))
		w.signal("stop", stop)
		_, err = claim.Signals(context.Background())
		w.ok(err)
		w.ok(claim.Save(context.Background(), state.Change{}))
		w.die()
		b.breaks("get delete")
		w.engine()
		w.finished("interrupted", "interrupted")
	})
	t.Run("a watchdog ends it", func(t *testing.T) {
		w, b := newWorld(t), newBucket()
		w.objects = b
		w.start(w.much())
		for range state.MaxCrashes {
			claim, err := w.ledger("").Take(context.Background(), "op")
			w.ok(err)
			w.equal(claim != nil, true)
			w.die()
		}
		// It has no credentials for the bucket.
		w.objects = nil
		w.replies = []reply{says("never")}
		w.engine()
		w.finished("abandoned", "lease_expired")
		w.equal(b.count("get"), 0)
	})
	t.Run("a part is gone", func(t *testing.T) {
		w, b := newWorld(t), newBucket()
		w.objects = b
		w.replies = []reply{says("never")}
		w.start(w.much())
		b.objects = map[string][]byte{}
		w.engine()
		w.finished("abandoned", "lease_expired")
		w.equal(len(w.requests), 0)
	})
}

// A result that is too large for Redis stays there when the bucket is away: the
// tool cannot run again.
func TestALargeResultSurvivesWithoutTheObjectStore(t *testing.T) {
	w, b := newWorld(t), newBucket()
	w.objects = b
	b.breaks("put")
	r := w.request()
	large := dense(5 << 20)
	started := make(chan struct{})
	w.replies = []reply{says("", `write {"path":"a"}`), func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	w.tools["write"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Success: true, Content: "ok", StateJson: string(js.Stringify(js.Obj("text", large)))}}})
	}
	w.start(r)
	_, kill := w.engine()
	<-started
	kill()
	w.die()
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.calls), 1)
	w.is("true", `SELECT state->>'text' = $1 FROM message_plugins`, large)
}
