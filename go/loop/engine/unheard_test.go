package engine

import (
	"context"
	"testing"

	"github.com/lobehub/lobehub/go/agent/testredis"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
	"github.com/lobehub/lobehub/go/loop/provider"
)

// Messages between workers are hints. Without them a worker finds a new turn
// and one that woke up by looking, and a signal when it renews its lease.
func TestNobodyIsTold(t *testing.T) {
	t.Run("start and wake up", func(t *testing.T) {
		w := newWorld(t)
		testredis.Mute(w.redis)
		w.replies = []reply{says("", `remove {}`), says("done")}
		w.tools["remove"] = gives("removed")
		w.engine()
		w.start(w.request())
		event(w, (*loopv1.TurnEvent).GetParked)
		w.approve("approve")
		w.finished("done", "done")
	})
	t.Run("stop", func(t *testing.T) {
		w := newWorld(t)
		testredis.Mute(w.redis)
		w.replies = []reply{func(ctx context.Context, _ *Request) (*provider.Completion, error) {
			w.stop()
			<-ctx.Done()
			return nil, context.Cause(ctx)
		}}
		w.engine()
		w.start(w.request())
		w.finished("interrupted", "interrupted")
	})
}
