package engine

import (
	"context"
	"strings"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// A member's summary replaces the rows while another call still runs, and a message joins right after.
func TestAMessageRightAfterTheSummaryOfAMember(t *testing.T) {
	for _, change := range []bool{false, true} {
		t.Run(map[bool]string{false: "same worker", true: "another worker"}[change], func(t *testing.T) {
			w := newWorld(t)
			asked := make(chan struct{}, 1)
			second := says("done")
			if change {
				second = func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
					asked <- struct{}{}
					<-ctx.Done()
					return nil, ctx.Err()
				}
			}
			w.replies = []reply{says("", `read {}`, `write {}`), second, says("done")}
			w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2"}}})
			}
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				time.Sleep(300 * time.Millisecond)
				w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('m1', 'assistant', 'm1 says', 'u', 'tpc')`)
				w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
					DispatchId: "a1/1", Content: "spoke", Success: true, MetadataJson: `{"mergeState":true,"wholeConversationAt":1}`,
					MessagesJson: `[{"id":"g1","role":"compressedGroup","content":"They met."},{"id":"m1","role":"assistant","content":"m1 says","agentId":"helper","metadata":{"orchestrationRole":"member"}}]`,
				}}})
				w.steer("check the tests too")
				time.Sleep(300 * time.Millisecond)
				return gives("x")(ctx, r, receive)
			}
			w.start(w.request())
			_, kill := w.engine()
			last := 1
			if change {
				select {
				case <-asked:
				case <-time.After(5 * time.Second):
					t.Fatalf("no second request: %s", w.rows())
				}
				kill()
				w.die()
				w.engine()
				last = 2
			}
			if f := event(w, (*agentruntimev1.TurnEvent).GetFinished); f.GetStatus() != "done" {
				t.Fatalf("%s %s\n%s", f.GetStatus(), f.GetErrorJson()[:90], w.rows())
			}
			for i := 1; i <= last; i++ {
				_, tail, _ := strings.Cut(w.sent(i), "</compressed_history_summary>")
				t.Logf("request %d after the summary: %q", i+1, tail)
			}
			if !strings.Contains(w.sent(last), "check the tests too") {
				t.Error("the message of the user is not in the request")
			}
		})
	}
}
