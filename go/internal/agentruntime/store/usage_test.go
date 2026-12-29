package store

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"slices"
	"testing"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// The cases were recorded by scripts/record-topic-usage.mts. USAGE_CASES
// replaces them with a larger set.
func TestTopicUsageMatchesLobeHub(t *testing.T) {
	s := open(t)
	path := os.Getenv("USAGE_CASES")
	if path == "" {
		path = "testdata/topic_usage.jsonl.gz"
	}
	file, err := os.Open(path)
	check(t, err)
	defer file.Close()
	unzipped, err := gzip.NewReader(file)
	check(t, err)
	s.exec(t, `INSERT INTO users (id) VALUES ('u'), ('other')`)
	cases := json.NewDecoder(unzipped)
	n := 0
	for ; cases.More(); n++ {
		var c struct {
			Messages, Operations json.RawMessage
			Topic                map[string]any
		}
		check(t, cases.Decode(&c))
		id := fmt.Sprint("t", n)
		s.exec(t, `INSERT INTO topics (id, user_id, total_tokens) VALUES ($1, 'u', 1)`, id)
		s.exec(t, `INSERT INTO messages (id, topic_id, role, user_id, provider, model, usage, metadata, is_deleted)
			SELECT gen_random_uuid(), $1, r.* FROM jsonb_to_recordset($2)
			AS r(role text, user_id text, provider text, model text, usage jsonb, metadata jsonb, is_deleted bool)`, id, c.Messages)
		s.exec(t, `INSERT INTO agent_operations (id, topic_id, status, user_id, provider, model, usage, cost)
			SELECT gen_random_uuid(), $1, 'done', 'u', r.* FROM jsonb_to_recordset($2)
			AS r(provider text, model text, usage jsonb, cost jsonb)`, id, c.Operations)
		check(t, refreshTopicUsage(t.Context(), db.New(s.pool), Turn{TopicID: id, UserID: "u"}))
		var got map[string]any
		check(t, json.Unmarshal([]byte(s.read(t, `SELECT jsonb_build_object('usage', usage, 'cost', cost, 'total_cost', total_cost::text,
			'total_input_tokens', total_input_tokens::text, 'total_output_tokens', total_output_tokens::text, 'total_tokens', total_tokens::text)
			FROM topics WHERE id = $1`, id)), &got))
		for _, side := range []map[string]any{got, c.Topic} {
			if cost, ok := side["cost"].(map[string]any); ok {
				models := cost["llm"].(map[string]any)["byModel"].([]any)
				slices.SortFunc(models, func(a, b any) int { return cmpJSON(a, b) })
			}
		}
		if where := differs(got, c.Topic); where != "" {
			t.Fatalf("case %d differs at %s\ngot  %v\nwant %v", n, where, got, c.Topic)
		}
	}
	if n < 50 {
		t.Fatalf("only %d cases", n)
	}
}

func cmpJSON(a, b any) int {
	x, _ := json.Marshal(a.(map[string]any)["id"])
	y, _ := json.Marshal(b.(map[string]any)["id"])
	return slices.Compare(x, y)
}

// differs returns the path of the first difference. Sums may differ in their
// last digit, because the database returns groups in any order.
func differs(a, b any) string {
	switch x := a.(type) {
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return "/"
		}
		for k := range x {
			if _, ok := y[k]; !ok {
				return "/" + k
			}
			if at := differs(x[k], y[k]); at != "" {
				return "/" + k + at
			}
		}
		return ""
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return "/"
		}
		for i := range x {
			if at := differs(x[i], y[i]); at != "" {
				return fmt.Sprint("/", i, at)
			}
		}
		return ""
	}
	m, mok := number(a)
	n, nok := number(b)
	if mok && nok && math.Abs(m-n) < 1e-9 || a == b {
		return ""
	}
	return "/"
}

func number(v any) (float64, bool) {
	switch v := v.(type) {
	case float64:
		return v, true
	case string:
		var n float64
		err := json.Unmarshal([]byte(v), &n)
		return n, err == nil
	}
	return 0, false
}
