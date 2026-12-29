package tracing

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// turnSchema marks the steps of this engine.
const turnSchema = "turn.trace.v1"

// step is a closed step, ready to be stored.
type step struct {
	// seq counts from 1.
	seq                uint64
	kind               string
	iteration          uint32
	started, completed int64
	llmCall            string
	calls              []timing
	pool               *poolIndex
	body               []byte
}

// timing is what the list of model requests shows: nothing of what was sent.
type timing struct {
	LLMCall   string           `json:"llmCallId"`
	Epoch     uint64           `json:"epoch"`
	Iteration uint32           `json:"iterationNo"`
	Model     string           `json:"model"`
	Provider  string           `json:"provider"`
	Status    string           `json:"status"`
	Reserved  int64            `json:"reservedAtMs"`
	Completed int64            `json:"completedAtMs,omitempty"`
	Timing    map[string]int64 `json:"timing,omitempty"`
}

// readQueue puts the queued parts together. A step that cannot be read is left
// out, and shows up as a gap.
func readQueue(a *about, items []string) (steps []step, broken []error) {
	var parts [][]byte
	var of uint64 // the step that they belong to
	for _, one := range items {
		head, body, ok := strings.Cut(one, ":")
		index, err := strconv.ParseUint(head[min(1, len(head)):], 10, 31)
		if !ok || err != nil {
			broken = append(broken, errCorrupt)
			continue
		}
		if index != of && parts != nil {
			// The rest of that step was not saved.
			broken, parts = append(broken, errCorrupt), nil
		}
		of = index
		raw, err := decompress([]byte(body))
		if err == nil && len(raw) == 0 {
			err = errCorrupt
		}
		if err != nil {
			// The step cannot be complete without it.
			raw = nil
		}
		parts = append(parts, raw)
		if head[0] != 'e' {
			continue
		}
		done, err := closeStep(a, index+1, parts)
		parts = nil
		if err != nil {
			broken = append(broken, err)
			continue
		}
		steps = append(steps, done)
	}
	return steps, broken
}

// merge joins the parts of a step: lists are appended to each other, null takes
// a field away, and any other field replaces the one before.
func merge(parts [][]byte) (object, error) {
	out := object{}
	for _, raw := range parts {
		fields, err := parseObject(raw)
		if err != nil {
			return nil, err
		}
		for _, f := range fields {
			switch f.name {
			case "events", "toolsResult":
				if string(f.value) == "null" {
					out.remove(f.name)
				} else {
					out.set(f.name, join(out.get(f.name), f.value))
				}
			case "turn":
				err = unite(&out, f, []string{"llmCalls", "withheld"}, []string{"pool", "requests"})
			case "contextEngine":
				err = unite(&out, f, nil, []string{"pool"})
			case "context":
				err = unite(&out, f, nil, nil)
			default:
				if string(f.value) == "null" {
					out.remove(f.name)
				} else {
					out.set(f.name, f.value)
				}
			}
			if err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}

// unite merges the fields of an object, of which some are lists or objects that
// grow.
func unite(into *object, f field, lists, maps []string) error {
	more, err := parseObject(f.value)
	if err != nil {
		return err
	}
	have := object{}
	if raw := into.get(f.name); raw != nil {
		if have, err = parseObject(raw); err != nil {
			return err
		}
	}
	for _, one := range more {
		old := have.get(one.name)
		switch {
		case string(one.value) == "null":
			have.remove(one.name)
		case old != nil && contains(lists, one.name):
			have.set(one.name, join(old, one.value))
		case old != nil && contains(maps, one.name):
			a, err := parseObject(old)
			if err != nil {
				return err
			}
			b, err := parseObject(one.value)
			if err != nil {
				return err
			}
			for _, entry := range b {
				a.set(entry.name, entry.value)
			}
			have.set(one.name, a.bytes())
		default:
			have.set(one.name, one.value)
		}
	}
	into.set(f.name, have.bytes())
	return nil
}

func contains(names []string, name string) bool {
	for _, one := range names {
		if one == name {
			return true
		}
	}
	return false
}

func closeStep(a *about, seq uint64, parts [][]byte) (step, error) {
	fields, err := merge(parts)
	if err != nil {
		return step{}, err
	}
	var facts struct {
		Index     *uint64  `json:"stepIndex"`
		Kind      string   `json:"stepType"`
		Started   int64    `json:"startedAt"`
		Completed int64    `json:"completedAt"`
		Time      *float64 `json:"executionTimeMs"`
		Cost      *float64 `json:"totalCost"`
		Tokens    *float64 `json:"totalTokens"`
		Turn      struct {
			Schema    string            `json:"schema"`
			Iteration uint32            `json:"iterationNo"`
			LLMCall   string            `json:"llmCallId"`
			Calls     []json.RawMessage `json:"llmCalls"`
		} `json:"turn"`
	}
	small := object{}
	for _, name := range []string{"stepIndex", "stepType", "startedAt", "completedAt", "executionTimeMs", "totalCost", "totalTokens", "turn"} {
		if raw := fields.get(name); raw != nil {
			small.set(name, raw)
		}
	}
	if json.Unmarshal(small.bytes(), &facts) != nil || facts.Index == nil || *facts.Index != seq-1 || facts.Kind != "call_llm" && facts.Kind != "call_tool" ||
		facts.Started <= 0 || facts.Completed < facts.Started || facts.Time == nil || facts.Cost == nil || facts.Tokens == nil ||
		facts.Turn.Schema != turnSchema || facts.Turn.Iteration == 0 {
		return step{}, errCorrupt
	}
	out := step{seq: seq, kind: facts.Kind, iteration: facts.Turn.Iteration, started: facts.Started, completed: facts.Completed, llmCall: facts.Turn.LLMCall}
	for _, raw := range facts.Turn.Calls {
		var one timing
		if json.Unmarshal(raw, &one) == nil && one.LLMCall != "" {
			out.calls = append(out.calls, one)
		}
	}
	if out.pool, err = indexPool(fields); err != nil {
		return step{}, err
	}
	if a.Signals {
		events := join(signal(a, seq-1, "before", facts.Started), fields.get("events"))
		fields.set("events", join(events, signal(a, seq-1, "after", facts.Completed)))
	}
	out.body = fields.bytes()
	if !json.Valid(out.body) {
		return step{}, errCorrupt
	}
	return out, nil
}

// signal is the event that the previous engine recorded on both sides of a step.
func signal(a *about, index uint64, side string, at int64) []byte {
	source := a.Operation + ":" + side + ":" + strconv.FormatUint(index, 10)
	return js.Stringify([]any{js.Obj(
		"data", js.Obj("chainId", "chain:"+source, "rootSourceId", source, "scopeKey", "topic:"+a.Topic, "sourceId", source, "sourceType", "runtime."+side+"_step"),
		"timestamp", float64(at), "type", "agent_signal.source",
	)})
}

// eventsOf reads a list of events.
func eventsOf(raw []byte) ([]json.RawMessage, error) {
	var events []json.RawMessage
	if raw = bytes.TrimSpace(raw); len(raw) == 0 || raw[0] != '[' || json.Unmarshal(raw, &events) != nil {
		return nil, errCorrupt
	}
	return events, nil
}
