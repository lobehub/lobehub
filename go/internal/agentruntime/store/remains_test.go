package store

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

// LobeHub decides which operations are turns of this engine. The query repeats
// its rule, and has to agree on the same samples.
func TestUnfinishedKnowsTheTurnsOfThisEngine(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/const/src/operationId/cases.json")
	check(t, err)
	var file struct {
		Cases []struct {
			ID, Note string
			Go       bool
		}
	}
	check(t, json.Unmarshal(raw, &file))
	s := open(t)
	s.exec(t, `INSERT INTO users (id) VALUES ('u')`)
	s.exec(t, `INSERT INTO topics (id, user_id) VALUES ('tpc', 'u')`)
	turns := 0
	for _, sample := range file.Cases {
		if sample.Go {
			turns++
		}
		s.exec(t, `INSERT INTO agent_operations (id, user_id, topic_id, status, metadata) VALUES ($1, 'u', 'tpc', 'running', '{"turn":{"deploymentId":"d"}}')`, sample.ID)
	}
	found, err := s.Unfinished(t.Context(), "d", "running", time.Now().Add(time.Hour), Unfinished{}, len(file.Cases))
	check(t, err)
	known := map[string]bool{}
	for _, turn := range found {
		known[turn.ID] = true
	}
	for _, sample := range file.Cases {
		if known[sample.ID] != sample.Go {
			t.Errorf("%s: %q", sample.Note, sample.ID)
		}
	}
	if turns == 0 || len(found) != turns {
		t.Errorf("%d of %d turns", len(found), turns)
	}
}
