package engine

import (
	"context"
	"fmt"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// round is what follows one reply: the steps the rules decided, taken in
// order.
type round struct {
	// Answer is the reply. Its calls hang on that row.
	Answer string `json:"answer"`
	// Sent is what the model sent, Calls what the rules understood of it.
	Sent    js.Array  `json:"sent,omitempty"`
	Calls   js.Array  `json:"calls,omitempty"`
	Refused []refusal `json:"refused,omitempty"`
	Offered []string  `json:"offered,omitempty"`

	Planned bool   `json:"planned,omitempty"`
	Steps   []step `json:"steps,omitempty"`
	// Actions counts the calls that got a row.
	Actions int `json:"actions,omitempty"`
	// Next is the parent of the next reply.
	Next string `json:"next,omitempty"`
	// Resumed is set when the model goes on with nothing but results from
	// outside. No message joins the turn then.
	Resumed bool `json:"resumed,omitempty"`
	// Halt is set when a tool ended the turn.
	Halt bool `json:"halt,omitempty"`
}

type refusal struct {
	ID    string  `json:"id"`
	Stale bool    `json:"stale,omitempty"`
	Limit float64 `json:"limit"`
}

// step is a rules.Step with what was done about it.
type step struct {
	Kind       agentruntime.StepKind `json:"kind"`
	Calls      js.Array              `json:"calls,omitempty"`
	Reason     string                `json:"reason,omitempty"`
	Detail     string                `json:"detail,omitempty"`
	Text       string                `json:"text,omitempty"`
	TextByCall map[string]string     `json:"textByCall,omitempty"`
	Note       string                `json:"note,omitempty"`
	Unresolved bool                  `json:"unresolved,omitempty"`

	Done bool `json:"done,omitempty"`
	// Runs are the calls while and after they run, one for each of Calls.
	Runs []*run `json:"runs,omitempty"`
	// Usage and Cost are the totals of the turn when the first call started.
	Usage object `json:"usage,omitempty"`
	Cost  object `json:"cost,omitempty"`
	// Todos is the list the last todo call of the batch left.
	Todos object `json:"todos,omitempty"`
	// Patches are the changes of materials that results brought, in order.
	Patches js.Array `json:"patches,omitempty"`
	// Reread is the conversation once a member of the group has put what the
	// turn did so far into a summary, and RereadAt when it was read. Every
	// member brings one. The turn goes on with the newest.
	Reread   js.Array `json:"reread,omitempty"`
	RereadAt float64  `json:"rereadAt,omitempty"`
	// Cards are the calls that wait for a person.
	Cards []*card `json:"cards,omitempty"`
	// Again counts how often calls of this answer were asked about before, each
	// time without the ones that were decided.
	Again int `json:"again,omitempty"`
	// Approved marks calls that a person allowed, and Together that they
	// decided about several at once.
	Approved bool `json:"approved,omitempty"`
	Together bool `json:"together,omitempty"`
}

// place is the row of a call.
type place struct {
	Action string `json:"action"`
	Row    string `json:"row"`
}

func (t *turn) newPlace(call object) place {
	r := t.Round
	action := fmt.Sprintf("%s/%d", r.Answer, r.Actions)
	r.Actions++
	return place{Action: action, Row: t.rowID(Row{Role: "tool", ID: messageID("tool", action), Answer: r.Answer, Call: js.String(call.Get("id"))})}
}

func (t *turn) toolMetadata(p place) object {
	return js.Obj("turnAction", js.Obj("actionId", p.Action, "dispatchId", p.Action), "operationId", t.id)
}

// serverCard marks a card that clients leave to the server.
func serverCard(mark object) object { return mark.With("runtimeType", "server") }

// openRow adds the row of a call to the conversation and returns it for the
// database. Change is what the row holds besides the call.
func (t *turn) openRow(p place, call, change object) store.NewTool {
	metadata := t.toolMetadata(p).Assign(obj(change.Get("metadata")))
	if mark := obj(change.Get("pluginIntervention")); mark != nil {
		change = change.With("pluginIntervention", serverCard(mark))
	}
	row := js.Obj(
		"id", p.Row, "role", "tool", "content", "", "parentId", t.Round.Answer, "createdAt", t.nowText(), "updatedAt", t.nowText(),
		"agentId", t.plan.start.GetScope().GetAgentId(), "plugin", call, "tool_call_id", call.Get("id"),
	).Assign(change).Set("metadata", metadata)
	t.put(row)
	return store.NewTool{
		ID: p.Row, CallID: js.String(call.Get("id")), Identifier: js.String(call.Get("identifier")), APIName: js.String(call.Get("apiName")),
		Arguments: argumentsText(call), Type: str(call.Get("type")), Content: str(row.Get("content")), Metadata: rawOf(metadata),
		Intervention: rawOf(row.Get("pluginIntervention")), State: rawOf(row.Get("pluginState")), Error: rawOf(row.Get("pluginError")),
	}
}

func argumentsText(call object) string {
	switch arguments := call.Get("arguments").(type) {
	case string:
		return arguments
	default:
		if js.Nullish(arguments) {
			return ""
		}
		return string(js.Stringify(arguments))
	}
}

// act takes the next step of the round.
func (t *turn) act(ctx context.Context) error {
	r := t.Round
	if !r.Planned {
		if err := t.planRound(); err != nil {
			return err
		}
	}
	open := false
	for i := range r.Steps {
		s := &r.Steps[i]
		if s.Done {
			continue
		}
		switch s.Kind {
		case agentruntime.StepReject:
			t.refuse(s)
		case agentruntime.StepRun:
			waiting, err := t.runCalls(ctx, s)
			if err != nil {
				return err
			}
			// Refusals need no answer from outside, so they do not wait for
			// it. A question to a person does.
			open = open || waiting
			s.Done = !waiting
		case agentruntime.StepAsk:
			if open {
				return t.wait(ctx, forTools)
			}
			t.askPeople(s)
			decided, err := t.decide(ctx, i)
			if err != nil || decided {
				return err
			}
			return t.wait(ctx, forPeople)
		case agentruntime.StepFinish:
			if open {
				return t.wait(ctx, forTools)
			}
			t.end(end{Status: "done", Reason: completionOf(s.Reason), FinishReason: s.Reason, Detail: s.Detail})
			return nil
		}
	}
	if open {
		return t.wait(ctx, forTools)
	}
	return t.endRound(ctx)
}

// completionOf maps the reason of the previous runtime to the one stored on
// the operation.
func completionOf(reason string) string {
	if reason == "tool_name_unresolved" {
		return reason
	}
	return "done"
}

// planRound decides what follows the reply.
func (t *turn) planRound() error {
	r := t.Round
	isNew := t.count()
	in := &agentruntime.Turn{
		Calls: r.Calls, Sent: r.Sent, Manifests: agentruntime.EffectiveManifests(t.runState()), Policy: t.plan.policy(), Names: t.Names,
		Allowed: t.plan.allowed(), Offered: r.Offered, Execution: obj(t.plan.materials.Get("execution")),
		Finishing: t.Forced != "", TimedOut: t.Forced == timeLimit, UnresolvedRounds: t.Unresolved,
	}
	for _, id := range t.enabled() {
		in.Policy.EnabledTools = append(in.Policy.EnabledTools, str(id))
	}
	for _, tool := range t.Activated {
		in.Activated = append(in.Activated, str(obj(tool).Get("id")))
	}
	for _, one := range r.Refused {
		in.OverLimit = append(in.OverLimit, agentruntime.OverLimit{ID: one.ID, Stale: one.Stale, Limit: one.Limit})
	}
	steps, unknown, err := agentruntime.AfterReply(in)
	if err != nil {
		return &failure{thrown("Error", err.Error())}
	}
	for _, name := range unknown {
		t.log.Warn("a tool asks for an audit this engine does not have", "audit", name)
	}
	r.Planned, r.Next = true, r.Answer
	for _, one := range steps {
		r.Steps = append(r.Steps, step{
			Kind: one.Kind, Calls: one.Calls, Reason: one.Reason, Detail: one.Detail, Text: one.Text, TextByCall: one.TextByCall,
			Note: one.Note, Unresolved: one.Unresolved,
		})
		if one.Kind == agentruntime.StepFinish {
			// Ending the run was never a step of its own.
			t.Step--
			t.Steps--
			t.countProgress()
			isNew = false
		}
	}
	if isNew {
		t.stepping()
	}
	return nil
}

// refuse answers calls that do not run.
func (t *turn) refuse(s *step) {
	r := t.Round
	if s.Unresolved {
		t.noteReply(s)
		t.Unresolved++
	}
	one := agentruntime.Step{Reason: s.Reason, Text: s.Text, TextByCall: s.TextByCall}
	var rows []store.NewTool
	var ends []callEnd
	for _, item := range s.Calls {
		call := obj(item)
		result, row := agentruntime.RefusedResult(one, call)
		at := t.newPlace(call)
		rows = append(rows, t.openRow(at, call, row))
		t.remember(js.Obj("content", result.Get("content"), "id", at.Row, "role", "tool", "tool_call_id", call.Get("id")))
		r.Next = at.Row
		t.countTool(call, 0, false, 0)
		t.ran(call, result, nil)
		ends = append(ends, t.showResult(at.Row, call, result, 0, 0))
	}
	s.Done = true
	t.write(write{Tools: rows, Parent: r.Answer, Ends: ends})
}

// noteReply stores calls nobody understood in the reply, and what the reader
// should know about them.
func (t *turn) noteReply(s *step) {
	reply := t.rowOf(t.Round.Answer)
	if reply == nil {
		return
	}
	change := &store.Answer{ID: t.Round.Answer, Tools: rawOf([]any(s.Calls)), Model: str(reply.Get("model")), Provider: str(reply.Get("provider"))}
	next := reply.With("tools", []any(s.Calls))
	if content, ok := agentruntime.NotedReply(reply, s.Note); ok {
		next.Set("content", content)
		change.Content = &content
		if t.memory != nil {
			t.remember(t.memory.Find(t.Round.Answer).With("content", content))
		}
	}
	t.put(next)
	progress := t.Progress
	t.write(write{Answer: change, Progress: &progress})
}

// rowOf is a row of the conversation, or nil.
func (t *turn) rowOf(id string) object {
	for _, row := range t.talk.Rows {
		if obj(row).Get("id") == id {
			return obj(row)
		}
	}
	return t.talk.Row(id)
}

func toolName(call object) string {
	return js.String(call.Get("identifier")) + "/" + js.String(call.Get("apiName"))
}

func (t *turn) countTool(call object, millis float64, success bool, cost float64) {
	next := agentruntime.Usage{Usage: t.Usage, Cost: t.Cost}.AddToolCall(toolName(call), millis, success, cost, t.nowText())
	t.Usage, t.Cost = next.Usage, next.Cost
	t.countProgress()
}

// showResult tells the end of a call, and returns what another worker would need
// to do so.
func (t *turn) showResult(row string, call, result object, attempts, most int) callEnd {
	t.tell("tool_end", resultEvent(t.Round.Answer, call, result, attempts, most))
	millis, _ := result.Get("executionTime").(float64)
	return callEnd{
		Row: row, Parent: t.Round.Answer, Step: max(t.Steps-1, 0), Success: js.Truthy(result.Get("success")), Millis: millis, Attempts: attempts, Most: most,
	}
}

func resultEvent(answer string, call, result object, attempts, most int) object {
	return js.Obj(
		"executionTime", js.Coalesce(result.Get("executionTime"), 0.0), "isSuccess", result.Get("success"),
		"attempts", float64(attempts), "maxAttempts", float64(most),
		"payload", js.Obj("parentMessageId", answer, "toolCalling", call), "phase", "tool_execution", "result", agentruntime.EventResult(result),
	)
}

// tellAgain tells the ends of calls that the last worker may not have told
// anybody. People then read the rows, which have everything.
func (t *turn) tellAgain() {
	for _, w := range t.writes {
		for _, one := range w.Ends {
			row := t.rowOf(one.Row)
			if row == nil {
				continue
			}
			result := js.Obj("content", row.Get("content"), "executionTime", one.Millis, "state", js.Coalesce(row.Get("pluginState"), js.Undefined),
				"error", js.Coalesce(row.Get("pluginError"), js.Undefined), "success", one.Success)
			t.told = append(t.told, Update{Kind: "tool_end", Step: one.Step, Data: resultEvent(one.Parent, obj(row.Get("plugin")), result, one.Attempts, one.Most)})
		}
	}
}

// endRound goes on to the next reply, unless the round ended the turn.
func (t *turn) endRound(ctx context.Context) error {
	r := t.Round
	if r.Halt {
		t.end(end{Status: "done", Reason: "done"})
		return nil
	}
	t.rounded()
	if t.overBudget() {
		return nil
	}
	// Before the next reply gets a row, which would stay empty.
	if err := t.mayGoOn(ctx); err != nil {
		return err
	}
	t.Parent = r.Next
	if !r.Resumed {
		if joined, err := t.join(ctx, t.nextRound); joined || err != nil || t.Next != acting {
			return err
		}
	}
	t.nextRound()
	return nil
}

// nextRound goes on to the next reply.
func (t *turn) nextRound() {
	if t.Begun {
		t.stepped()
		t.reportCalls()
	}
	t.Round, t.Next, t.Begun = nil, asking, false
	if t.Answer != "" {
		return
	}
	// The calls of the round are counted when all of them ended.
	progress := t.Progress
	t.write(write{Open: t.nextAnswer(), Progress: &progress})
}

// overBudget ends a turn that cost more than it may.
func (t *turn) overBudget() bool {
	most := t.plan.start.GetLimits().GetMaxCost()
	if most <= 0 || t.Progress.Cost-t.Before <= most {
		return false
	}
	t.end(end{Status: "done", Reason: "cost_limit", FinishReason: "cost_limit_exceeded"})
	return true
}
