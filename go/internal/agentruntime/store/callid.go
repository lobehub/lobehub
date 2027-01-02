package store

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
)

// maxCallID is more than the ID of a call from any provider needs.
const maxCallID = 256

// thoughtInID is what LiteLLM, and relays that copy it, append to the ID of a
// call: the thought signature of Gemini.
var thoughtInID = regexp.MustCompile(`__thought__[\w+/=-]+`)

// CallIDError reports tool messages that can never be stored: the ID of a call
// does not fit into its index. The rules and the text are those of LobeHub's
// packages/utils/src/toolCallIdIssue.ts.
type CallIDError struct {
	Length int
	// Thought is set when a gateway put a thought signature into the ID.
	Thought bool
	refused error
}

// Unwrap returns what the database said, so that nobody tries it again.
func (e *CallIDError) Unwrap() error { return e.refused }

func (e *CallIDError) Error() string {
	text := fmt.Sprintf("This tool call could not be saved: its ID (%d characters) is too long to store", e.Length)
	if !e.Thought {
		return text + "."
	}
	return text + `, because your upstream gateway embedded a Gemini thought signature in it ("__thought__"). ` +
		"If the gateway is LiteLLM, set `thought_signature_in_tool_call_id: false` on the model (LiteLLM v1.109.0 or later); " +
		"for any other gateway or relay, report this to its provider."
}

// longCallID names the call whose ID the index refused. It returns any other
// error as it is.
func longCallID(err error, tools []NewTool) error {
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != "54000" || !strings.Contains(pg.Message, "index row") {
		return err
	}
	var found *CallIDError
	for _, one := range tools {
		thought := thoughtInID.MatchString(one.CallID)
		if (thought || len(one.CallID) > maxCallID) && (found == nil || len(one.CallID) > found.Length) {
			found = &CallIDError{Length: len(one.CallID), Thought: thought, refused: err}
		}
	}
	if found == nil {
		return err
	}
	return found
}
