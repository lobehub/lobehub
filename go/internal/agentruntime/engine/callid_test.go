package engine

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// withID gives the last call of a reply another ID.
func withID(answer reply, id string) reply {
	return func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		c, err := answer(ctx, r)
		c.ToolCalls[len(c.ToolCalls)-1].Set("id", id)
		return c, err
	}
}

// The database refuses the rows of these calls for good. The user learns why at
// once, and not that the turn was abandoned after some tries.
func TestACallWithAnIDTooLongToStoreEndsTheTurn(t *testing.T) {
	// PostgreSQL would compress anything simpler until it fits.
	random := make([]byte, 6000)
	_, _ = rand.Read(random)
	long := base64.StdEncoding.EncodeToString(random)
	for name, id := range map[string]string{
		"ToolCallIdEmbedsThoughtSignature": "call_1__thought__" + long,
		"pg_54000":                         "call_" + strings.NewReplacer("+", "x", "/", "x", "=", "x").Replace(long),
	} {
		for kind, calls := range map[string][]string{"run": {"read {}", "read {}"}, "ask": {"remove {}"}, "both": {"read {}", "remove {}"}} {
			t.Run(name+" "+kind, func(t *testing.T) {
				w := newWorld(t)
				w.replies = []reply{withID(says("", calls...), id)}
				w.tools["read"] = gives("never asked")
				w.start(w.request())
				w.engine()
				w.finished("error", "error")
				w.equal(len(w.requests), 1)
				w.is(fmt.Sprintf(`[%q]`, name), `SELECT jsonb_agg(error ->> 'type') FROM messages WHERE role = 'assistant'`)
				message := w.read(`SELECT error ->> 'message' FROM messages WHERE role = 'assistant'`)
				w.equal(strings.Contains(message, "thought_signature_in_tool_call_id: false"), name != "pg_54000")
				w.equal(strings.Contains(message, fmt.Sprintf("(%d characters)", len(id))), true)
				w.is("0", `SELECT count(*) FROM message_plugins WHERE length(tool_call_id) > 256`)
			})
		}
	}
}
