package store

import (
	"context"
	"encoding/json"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// Decision is what a person answered about a call. LobeHub keeps the records
// of its approvals itself; here only the card changes.
type Decision struct {
	MessageID    string
	Intervention json.RawMessage
	// Arguments replace those of the model when the person edited them.
	Arguments *string
	CallID    string
	AnswerID  string
	// Card is set when the decision is also the result of the call, such as an
	// answer or a refusal. An approved tool still has to run.
	Card *ToolOutcome
}

// Decide records a decision on the card of its call.
func (s *Store) Decide(ctx context.Context, t Turn, d Decision) error {
	var e encoder
	plugin := db.SaveToolPluginParams{ID: d.MessageID, Intervention: e.json(d.Intervention)}
	if d.Arguments != nil {
		arguments := clean(*d.Arguments)
		plugin.Arguments = &arguments
	}
	if e.err != nil {
		return e.err
	}
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		if d.Arguments != nil && d.AnswerID != "" {
			if err := q.CorrectCall(ctx, db.CorrectCallParams{ID: d.AnswerID, CallID: d.CallID, Arguments: *plugin.Arguments}); err != nil {
				return err
			}
		}
		if err := q.SaveToolPlugin(ctx, plugin); err != nil {
			return err
		}
		if d.Card != nil {
			return closeTool(ctx, q, t, *d.Card)
		}
		return nil
	})
}
