package engine

import (
	"context"
	"fmt"
	"slices"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// card is a call that waits for a person.
type card struct {
	place
	// Asked is set once the row says so for this turn.
	Asked bool `json:"asked,omitempty"`
}

// askPeople shows calls that need an answer.
func (t *turn) askPeople(s *step) {
	index := t.Step - 1
	batch := fmt.Sprintf("%s:%d:%s", t.id, index, t.Round.Answer)
	if s.Again > 0 {
		// The previous engine asked again in another operation. Here only this
		// tells the batch from the ones before it: a decision resets Step.
		batch = fmt.Sprintf("%s:%d", batch, s.Again)
	}
	if s.Cards == nil {
		var rows []store.NewTool
		for i, call := range s.Calls {
			at := t.newPlace(obj(call))
			rows = append(rows, t.openRow(at, obj(call), js.Obj("pluginIntervention", question(batch, i, t.id, index))))
			s.Cards = append(s.Cards, &card{place: at, Asked: true})
		}
		t.askedPeople(s.Calls)
		t.write(write{Tools: rows, Parent: t.Round.Answer})
		return
	}
	if slices.ContainsFunc(s.Cards, func(c *card) bool { return !c.Asked }) {
		t.askedPeople(s.Calls)
	}
	for i, c := range s.Cards {
		if c.Asked {
			continue
		}
		c.Asked = true
		intervention := question(batch, i, t.id, index)
		t.settleRow(c.Row, js.Obj("pluginIntervention", intervention))
		t.write(write{Decision: &store.Decision{MessageID: c.Row, Intervention: rawOf(intervention)}})
	}
}

func question(batch string, item int, operation string, step int) object {
	return js.Obj("batchId", batch, "itemIndex", float64(item), "operationId", operation, "status", "pending", "stepIndex", float64(step))
}

// decide applies what people answered about the cards of step at. It reports
// false when nobody did yet. Decisions made together are carried out together:
// the first ones wait.
func (t *turn) decide(ctx context.Context, at int) (bool, error) {
	s := &t.Round.Steps[at]
	waiting := t.Decisions
	t.Decisions = nil
	answered, from := map[*card]*agentruntimev1.SignalRequest{}, map[*card]decided{}
	var order []*card // as the decisions came
	for _, one := range waiting {
		signal, err := readSignal(one.body)
		if err != nil {
			return false, err
		}
		decision := signal.GetDecision()
		for _, c := range s.Cards {
			if decision.GetToolMessageId() == c.Row || decision.GetToolMessageId() == "" && decision.GetActionId() == c.Action {
				// A second one only gets here when the first was given up.
				answered[c], from[c] = signal, one
				order = append(slices.DeleteFunc(order, func(o *card) bool { return o == c }), c)
			}
		}
	}
	var early []*card
	for _, c := range order {
		decision := answered[c].GetDecision()
		if countBatch(answered, decision.GetResolutionId()) < int(decision.GetBatchSize()) {
			early = append(early, c)
		}
	}
	for _, c := range early {
		t.Decisions = append(t.Decisions, from[c])
		delete(answered, c)
	}
	order = slices.DeleteFunc(order, func(c *card) bool { return answered[c] == nil })
	if len(answered) == 0 {
		return false, nil
	}

	s.Done = true
	t.resumed()
	t.newRun()
	for _, c := range slices.Backward(order) {
		if next := answered[c].GetDecision().GetPlan(); next != nil {
			if err := t.renew(ctx, next); err != nil {
				return false, err
			}
			break
		}
	}
	run, ask := step{Kind: agentruntime.StepRun, Approved: true}, step{Kind: agentruntime.StepAsk, Again: s.Again + 1}
	// The next answer hangs on the first card that was decided. After calls that
	// were allowed together it hangs on the answer that made them.
	t.Round.Next = order[0].Row
	refused := false
	for i, c := range s.Cards {
		signal := answered[c]
		if signal == nil {
			ask.Calls = append(ask.Calls, s.Calls[i])
			ask.Cards = append(ask.Cards, &card{place: c.place})
			continue
		}
		t.Approvals++
		decision, call := signal.GetDecision(), obj(s.Calls[i])
		if set := decision.GetApproval(); set != nil {
			t.amend.Approval = set
			if err := t.amended(ctx, ""); err != nil {
				return false, err
			}
		}
		switch decision.GetKind() {
		case "approve":
			call = t.approve(c, call, decision)
			run.Calls = append(run.Calls, call)
			run.Runs = append(run.Runs, newRunOf(c.place))
			run.Together = run.Together || decision.GetBatchSize() > 1
		case "answer", "skip":
			if err := t.answerCard(c, decision); err != nil {
				return false, err
			}
		default:
			t.rejectCard(c, decision)
			refused = refused || decision.GetKind() == "reject"
		}
	}
	if refused {
		t.end(end{Status: "interrupted", Reason: "interrupted", Interruption: js.Obj("canResume", false, "interruptedAt", t.nowText(), "reason", "human_rejected")})
		return true, nil
	}
	t.allowed(run.Calls, run.Runs)
	var more []step
	if len(run.Calls) > 0 {
		run.Usage, run.Cost = t.Usage, t.Cost
		more = append(more, run)
	}
	if len(ask.Calls) > 0 {
		more = append(more, ask)
	}
	if len(more) > 0 {
		t.begin()
	}
	t.Round.Steps = slices.Insert(t.Round.Steps, at+1, more...)
	return true, nil
}

// lastDecisions applies what people decided before the turn was stopped. A call
// they allowed does not start any more, but a refusal and its reason stay.
func (t *turn) lastDecisions(ctx context.Context) error {
	if t.Round == nil || len(t.Decisions) == 0 {
		return nil
	}
	for i := range t.Round.Steps {
		if s := &t.Round.Steps[i]; s.Cards != nil && !s.Done {
			_, err := t.decide(ctx, i)
			return err
		}
	}
	return nil
}

func countBatch(answered map[*card]*agentruntimev1.SignalRequest, resolution string) (n int) {
	for _, signal := range answered {
		if signal.GetDecision().GetResolutionId() == resolution {
			n++
		}
	}
	return n
}

func newRunOf(p place) *run { return &run{place: p, Attempt: 1} }

// newRun resets what the previous engine kept per operation. There an answer
// started an operation of its own.
func (t *turn) newRun() {
	t.Step, t.Begun, t.Guard, t.Forced, t.Unresolved, t.Summarized, t.Before = 0, false, nil, "", 0, false, t.Progress.Cost
	t.CallsBefore = t.Progress.LLMCalls
	t.Track = tracking{Reported: t.Track.Reported}
	t.Fresh = true
	t.forget()
}

func (t *turn) decisionMark(d *agentruntimev1.Decision, status string) object {
	return js.Obj("resolutionRequestId", d.GetResolutionId(), "status", status)
}

func (t *turn) approve(c *card, call object, d *agentruntimev1.Decision) object {
	mark := t.decisionMark(d, "approved")
	change := js.Obj("pluginIntervention", mark)
	decision := &store.Decision{MessageID: c.Row, Intervention: rawOf(mark), CallID: js.String(call.Get("id")), AnswerID: t.Round.Answer}
	if d.ArgumentsJson != nil {
		arguments := d.GetArgumentsJson()
		call = call.With("arguments", arguments)
		change.Set("plugin", call)
		decision.Arguments = &arguments
		if reply := t.rowOf(t.Round.Answer); reply != nil && t.isOwnRow(t.Round.Answer) {
			tools := slices.Clone(list(reply.Get("tools")))
			for i, tool := range tools {
				if obj(tool).Get("id") == call.Get("id") {
					tools[i] = obj(tool).With("arguments", arguments)
				}
			}
			t.put(reply.With("tools", tools))
		}
	}
	t.settleRow(c.Row, change)
	t.write(write{Decision: decision})
	return call
}

func (t *turn) isOwnRow(id string) bool {
	return slices.ContainsFunc(t.talk.Rows, func(row any) bool { return obj(row).Get("id") == id })
}

func (t *turn) rejectCard(c *card, d *agentruntimev1.Decision) {
	content := "User reject this tool calling without reason"
	mark := js.Obj()
	if reason := d.GetReason(); reason != "" {
		content = "User reject this tool calling with reason: " + reason
		mark.Set("rejectedReason", reason)
	}
	t.closeCard(c, content, mark.Assign(t.decisionMark(d, "rejected")), nil, nil)
}

// answerCard stores what a person answered as the result of the call.
func (t *turn) answerCard(c *card, d *agentruntimev1.Decision) error {
	mark := t.decisionMark(d, "approved")
	if d.GetKind() == "skip" {
		mark = js.Obj("rejectedReason", d.GetReason(), "resolutionRequestId", d.GetResolutionId(), "skipped", true, "status", "rejected")
	}
	state, err := parseObject(d.GetAnswer().GetStateJson(), "answer")
	if err != nil {
		return err
	}
	if d.GetAnswer().GetStateJson() == "" {
		state = nil
	}
	var failed any
	if text := d.GetAnswer().GetErrorJson(); text != "" {
		if failed, err = js.Parse(text); err != nil {
			return err
		}
	}
	t.closeCard(c, d.GetAnswer().GetContent(), mark, state, failed)
	return nil
}

func (t *turn) closeCard(c *card, content string, mark, state object, failed any) {
	metadata := t.toolMetadata(c.place)
	// A hook that withheld the answer leaves nothing of what the row showed.
	withheld := state.Get("type") == "blocked"
	shown := state
	if state != nil && !withheld {
		shown = obj(t.rowOf(c.Row).Get("pluginState")).Clone().Assign(state)
	}
	t.settleRow(c.Row, js.Obj("content", content, "metadata", metadata, "pluginIntervention", mark).
		Assign(ifSet("pluginState", objectOrNil(shown))).Assign(ifSet("pluginError", failed)))
	t.write(write{Decision: &store.Decision{MessageID: c.Row, Intervention: rawOf(mark), Card: &store.ToolOutcome{
		ID: c.Row, Content: content, Metadata: rawOf(metadata), State: rawOf(state), ReplaceState: withheld, Error: rawOf(failed),
	}}})
}

// beginWithCause starts a turn with the answer to a call of an earlier one.
func (t *turn) beginWithCause(cause *agentruntimev1.Cause) error {
	messages := t.talk.Messages()
	parent := ""
	var asked step
	asked.Kind = agentruntime.StepAsk
	var others []*card
	var calls []any
	for _, row := range agentruntime.PendingRows(messages) {
		pending := obj(row)
		c := &card{place: place{Row: str(pending.Get("id")), Action: t.id + "/" + str(pending.Get("id"))}}
		if c.Row == cause.GetToolMessageId() {
			parent = str(pending.Get("parentId"))
		}
		others = append(others, c)
		calls = append(calls, pending.Get("plugin"))
	}
	if parent == "" {
		row := t.talk.Row(cause.GetToolMessageId())
		if row == nil || js.Nullish(row.Get("plugin")) {
			return &failure{js.Obj("errorType", "ConversationParentMissing", "message", "The tool call this turn answers no longer exists.")}
		}
		parent = str(row.Get("parentId"))
		others = []*card{{place: place{Row: cause.GetToolMessageId(), Action: t.id + "/" + cause.GetToolMessageId()}}}
		calls = []any{agentruntime.CallOf(row)}
	}
	asked.Cards, asked.Calls = others, calls
	for _, c := range asked.Cards {
		// The rows already wait. They are asked again only if they stay open.
		c.Asked = true
	}
	decision := cause.GetDecision()
	decision.ToolMessageId = cause.GetToolMessageId()
	body, err := marshalSignal(&agentruntimev1.SignalRequest{TurnId: t.id, Kind: &agentruntimev1.SignalRequest_Decision{Decision: decision}})
	if err != nil {
		return err
	}
	t.Round = &round{Answer: parent, Planned: true, Steps: []step{asked}, Next: parent}
	t.Decisions = append(t.Decisions, decided{Part: decisionPrefix + "cause", body: body})
	t.Next = acting
	return nil
}
