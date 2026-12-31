package agentruntime

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func namesOf(in *js.Object) ToolNames { return ToolNames{int(number(in.Get("maxLength")))} }

// turnOf reads a turn from the state that the TypeScript agent keeps.
func turnOf(in *js.Object) *Turn {
	state, payload := js.AsObject(in.Get("state")), js.AsObject(get(in, "context", "payload"))
	turn := &Turn{
		Calls:            array(payload.Get("toolsCalling")),
		Sent:             array(get(payload, "result", "tool_calls")),
		Manifests:        EffectiveManifests(state),
		Policy:           &Policy{Intervention: js.AsObject(get(state, "principal", "policy", "userIntervention"))},
		Names:            namesOf(in),
		Allowed:          stringsOf(get(in, "config", "allowedToolNames")),
		Execution:        js.AsObject(get(state, "plan", "execution")),
		Finishing:        state.Get("forceFinish") == true,
		TimedOut:         state.Get("forceFinishReason") == "time_limit",
		UnresolvedRounds: int(number(state.Get("unresolvedToolFeedbackRounds"))),
	}
	for _, over := range array(payload.Get("overBudgetToolCalls")) {
		turn.OverLimit = append(turn.OverLimit, OverLimit{js.AsString(get(over, "id")), get(over, "kind") == "stale", number(get(over, "limit")), texts(get(over, "conflict"))})
	}
	for _, tool := range array(get(state, "operationToolSet", "tools")) {
		turn.Offered = append(turn.Offered, nameOf(tool))
	}
	for _, activation := range array(state.Get("activatedStepTools")) {
		turn.Activated = append(turn.Activated, js.AsString(get(activation, "id")))
	}
	return turn
}

// instruction is the form the TypeScript agent gives a step.
func instruction(step Step) *js.Object {
	switch {
	case step.Kind == StepFinish:
		return js.Obj("reason", step.Reason, "reasonDetail", step.Detail, "type", "finish")
	case step.Kind == StepAsk:
		return js.Obj("parentMessageId", "p", "pendingToolsCalling", step.Calls, "reason", step.Reason, "type", "request_human_approve")
	case step.Kind == StepRun && len(step.Calls) == 1:
		return js.Obj("payload", js.Obj("parentMessageId", "p", "toolCalling", step.Calls[0]), "type", "call_tool")
	case step.Kind == StepRun:
		return js.Obj("payload", js.Obj("parentMessageId", "p", "toolsCalling", step.Calls), "type", "call_tools_batch")
	}
	payload := js.Obj()
	if step.Text != "" {
		payload.Set("blockedContent", step.Text)
	}
	if step.TextByCall != nil {
		texts := js.Obj()
		for _, call := range step.Calls {
			id := js.AsString(get(call, "id"))
			texts.Set(id, step.TextByCall[id])
		}
		payload.Set("blockedContentByCallId", texts)
	}
	payload.Set("blockedReason", step.Reason)
	if step.Note != "" {
		payload.Set("parentNote", step.Note)
	}
	payload.Set("parentMessageId", "p")
	if step.Unresolved {
		payload.Set("unresolvedToolNames", true)
	}
	return js.Obj("payload", payload.Set("toolsCalling", step.Calls), "type", "resolve_blocked_tools")
}

func TestDecisions(t *testing.T) {
	compare(t, "decisions", map[string]answer{
		"nameLength": func(in *js.Object) (any, error) {
			return float64(ParseToolNames(js.AsString(in.Get("raw"))).MaxLength), nil
		},
		"generate": func(in *js.Object) (any, error) {
			return namesOf(in).Generate(js.AsString(in.Get("identifier")), js.AsString(in.Get("apiName")), js.AsString(in.Get("type"))), nil
		},
		"mostOutput": func(in *js.Object) (any, error) {
			model := Model{js.AsString(in.Get("provider")), js.AsString(in.Get("model"))}
			if most := MostOutput(array(in.Get("cards")), model, in.Get("reasoningEffort"), in.Get("requested")); most > 0 {
				return most, nil
			}
			return js.Undefined, nil
		},
		"resolve": func(in *js.Object) (any, error) {
			return namesOf(in).Resolve(array(in.Get("calls")), js.AsObject(in.Get("manifests")), stringsOf(in.Get("offered"))), nil
		},
		"reply": func(in *js.Object) (any, error) {
			turn := turnOf(in)
			steps, unknown, err := AfterReply(turn)
			if err != nil {
				return nil, err
			}
			if len(unknown) > 0 {
				return strings.Join(unknown, ", "), nil
			}
			instructions := []any{}
			for _, step := range steps {
				instructions = append(instructions, instruction(step))
			}
			if len(turn.Calls) == 0 && len(steps) == 1 {
				return instructions[0], nil
			}
			return instructions, nil
		},
		"pendingRows": func(in *js.Object) (any, error) { return list(PendingRows(messagesOf(in))), nil },
	})
}

func TestAPatternThisEngineCannotRunAsksTheUser(t *testing.T) {
	manifests := js.Obj("shell", js.Obj("api", []any{js.Obj("name", "run", "humanIntervention",
		[]any{js.Obj("match", js.Obj("command", js.Obj("type", "regex", "pattern", `(a)\1`)), "policy", "never")})}))
	call := js.Obj("identifier", "shell", "apiName", "run", "arguments", `{"command":"aa"}`)
	for mode, want := range map[string]Verdict{"manual": Ask, "headless": Reject} {
		got, err := CheckApproval(call, manifests, &Policy{Intervention: js.Obj("approvalMode", mode)})
		if err != nil || got.Verdict != want {
			t.Errorf("%s: %v, %v", mode, got, err)
		}
	}
}
