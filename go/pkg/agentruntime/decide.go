package agentruntime

import (
	"fmt"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	notAllowedText = "Tool execution blocked because the tool is not allowed in the current execution scope."

	// UnresolvedLimit is how many replies in a row may call tools that do not
	// exist before the next one ends the run.
	UnresolvedLimit = 2

	unresolvedReason   = "tool_name_unresolved"
	unresolvedStopNote = "Stopped after 3 consecutive replies called tools that do not exist."
	activateToolsName  = "lobe-activator____activateTools"
	devicePicker       = "lobe-remote-device"
)

// Turn is a finished model reply and the run it belongs to.
type Turn struct {
	// Calls are the calls that Resolve understood; Sent is what the model sent.
	Calls, Sent []any
	// OverLimit are the calls LimitCalls refused.
	OverLimit []OverLimit

	Manifests *js.Object
	Policy    *Policy
	Names     ToolNames
	// Allowed limits the run to these tool names when it is not nil.
	Allowed []string
	// Offered are the names sent to the model, Activated the tools it loaded.
	Offered, Activated []string
	// Execution is the run's execution plan.
	Execution *js.Object
	// Finishing is set once the run must end, TimedOut when that is because of
	// its time limit.
	Finishing, TimedOut bool
	// UnresolvedRounds counts the replies in a row, before this one, that were
	// refused as unresolved.
	UnresolvedRounds int
}

// StepKind is what a Step does.
type StepKind int

const (
	StepRun StepKind = iota
	StepReject
	StepAsk
	StepFinish
)

// Step is one thing to do after a reply.
type Step struct {
	Kind  StepKind
	Calls []any
	// Reason is stored with rejected calls, or says why the run finished.
	Reason, Detail string
	// Text answers rejected calls that have none of their own in TextByCall.
	Text       string
	TextByCall map[string]string
	// Note is added to the reply itself.
	Note string
	// Unresolved marks calls that are not part of the stored reply yet, and
	// counts a round.
	Unresolved bool
}

// AfterReply decides what follows a model reply: which calls run, in this
// order, which are refused and why, which wait for the user, or that the run is
// finished. Unknown audit names are returned for reporting.
func AfterReply(turn *Turn) (steps []Step, unknownAudits []string, err error) {
	if len(turn.Calls) == 0 {
		steps, err = afterNoCalls(turn)
		return steps, nil, err
	}

	empty, calls := PartitionEmptyArguments(turn.Calls, turn.Manifests)
	if len(empty) > 0 {
		step := Step{Kind: StepReject, Calls: empty, Reason: EmptyArgumentsReason, Text: emptyArgumentsText, TextByCall: map[string]string{}}
		for _, call := range empty {
			step.TextByCall[js.String(get(call, "id"))] = EmptyArgumentsText(js.AsObject(call))
		}
		steps = append(steps, step)
	}

	over := map[string]OverLimit{}
	for _, refused := range turn.OverLimit {
		over[refused.ID] = refused
	}
	overTexts := map[string]string{}
	var refused, allowed, denied, run, ask, reject []any
	for _, call := range calls {
		tool := js.AsObject(call)
		id := js.String(tool.Get("id"))
		if limit, ok := over[id]; ok {
			refused = append(refused, call)
			overTexts[id] = limit.explain(tool)
			continue
		}
		name := turn.Names.generate(js.String(tool.Get("identifier")), tool.Get("apiName"), tool)
		if turn.Allowed != nil && !slices.Contains(turn.Allowed, name) {
			denied = append(denied, call)
		} else {
			allowed = append(allowed, call)
		}
	}
	if len(refused) > 0 {
		steps = append(steps, Step{Kind: StepReject, Calls: refused, Reason: OverLimitReason, TextByCall: overTexts})
	}

	for _, call := range allowed {
		approval, err := CheckApproval(js.AsObject(call), turn.Manifests, turn.Policy)
		if err != nil {
			return nil, nil, err
		}
		if approval.UnknownAudit != "" {
			unknownAudits = append(unknownAudits, approval.UnknownAudit)
		}
		switch approval.Verdict {
		case Run:
			run = append(run, call)
		case Ask:
			ask = append(ask, call)
		case Reject:
			reject = append(reject, call)
		}
	}
	for _, step := range []Step{
		{Kind: StepRun, Calls: run},
		{Kind: StepReject, Calls: denied, Reason: "tool_not_allowed", Text: notAllowedText},
		{Kind: StepReject, Calls: reject, Reason: UnavailableReason, Text: UnavailableText},
		{Kind: StepAsk, Calls: ask, Reason: "human_intervention_required"},
	} {
		if len(step.Calls) > 0 {
			steps = append(steps, step)
		}
	}
	return steps, unknownAudits, nil
}

func afterNoCalls(turn *Turn) ([]Step, error) {
	reason, limit := "max_steps_completed", "max steps"
	if turn.TimedOut {
		reason, limit = "timeout", "its time limit"
	}
	var named []any
	var names []string
	for _, call := range turn.Sent {
		if name := nameOf(call); name != "" {
			named = append(named, call)
			names = append(names, name)
		}
	}
	every := strings.Join(names, ", ")
	if every == "" {
		every = "unnamed"
	}
	switch {
	case len(turn.Sent) == 0 && turn.Finishing:
		return finish(reason, "Force finish: LLM produced final text response after "+limit), nil
	case len(turn.Sent) == 0:
		return finish("completed", "LLM response completed without tool calls"), nil
	case turn.Finishing:
		return finish(reason, fmt.Sprintf("LLM returned %d unresolvable tool_calls after %s: %s", len(turn.Sent), limit, every)), nil
	case len(named) == 0:
		return nil, fmt.Errorf("LLM returned %d unresolvable tool_calls: unnamed", len(turn.Sent))
	}

	step := Step{Kind: StepReject, Reason: unresolvedReason, Text: explainUnresolved(names, turn), Unresolved: true}
	for _, call := range named {
		parts := strings.Split(nameOf(call), nameSeparator)
		step.Calls = append(step.Calls, js.Obj(
			"apiName", parts[min(1, len(parts)-1)],
			"arguments", get(call, "function", "arguments"),
			"id", get(call, "id"),
			"identifier", parts[0],
			"thoughtSignature", get(call, "thoughtSignature"),
			"type", "builtin",
		))
	}
	if turn.UnresolvedRounds < UnresolvedLimit {
		return []Step{step}, nil
	}
	step.Text += "\n\n" + unresolvedStopNote
	step.Note = unresolvedStopNote
	return append([]Step{step}, finish(unresolvedReason, fmt.Sprintf("LLM returned %d unresolvable tool_calls after %d consecutive rejected rounds: %s", len(turn.Sent), UnresolvedLimit, every))...), nil
}

func finish(reason, detail string) []Step {
	return []Step{{Kind: StepFinish, Reason: reason, Detail: detail}}
}

// explainUnresolved tells the model why each name did not work: the device is
// locked, the tool must be activated first, or no tool has the name.
func explainUnresolved(names []string, turn *Turn) string {
	locked := lockedDevice(turn.Execution)
	var pickers, inactive, identifiers, others []string
	for _, name := range names {
		identifier, _, _ := strings.Cut(name, nameSeparator)
		switch {
		case locked != "" && identifier == devicePicker:
			pickers = append(pickers, name)
		case isInactive(name, turn):
			inactive = append(inactive, name)
			if !slices.Contains(identifiers, identifier) {
				identifiers = append(identifiers, identifier)
			}
		default:
			others = append(others, name)
		}
	}
	var texts []string
	if len(pickers) > 0 {
		texts = append(texts, "Tool call rejected: "+strings.Join(pickers, ", ")+" is not available in this run. "+locked)
	}
	if len(inactive) > 0 {
		verb := "is"
		if len(inactive) > 1 {
			verb = "are"
		}
		quoted := js.Stringify(list(identifiers))
		texts = append(texts, fmt.Sprintf("Tool call rejected: %s %s not activated in this run. Call %s with identifiers %s first, then call it again.",
			strings.Join(inactive, ", "), verb, activateToolsName, quoted))
	}
	if len(others) > 0 {
		texts = append(texts, "Tool call rejected: no available tool is named "+strings.Join(others, ", ")+". Copy a name exactly as declared in the tools schema and call it again.")
	}
	return strings.Join(texts, "\n\n")
}

// isInactive reports a tool that exists and only waits to be activated.
func isInactive(name string, turn *Turn) bool {
	parts := strings.Split(name, nameSeparator)
	if !slices.Contains(turn.Offered, activateToolsName) || len(parts) != 2 || parts[0] == "" || parts[1] == "" ||
		slices.Contains(turn.Activated, parts[0]) {
		return false
	}
	return find(array(get(turn.Manifests.Get(parts[0]), "api")), "name", parts[1]) != nil
}

// lockedDevice explains why the run cannot switch devices, or is empty.
func lockedDevice(plan *js.Object) string {
	const hint = " You cannot activate another device from here. If the user wants a different device, tell them to pick it in the device selector of the chat input and send the message again."
	device := js.String(plan.Get("deviceId"))
	switch kind := plan.Get("kind"); {
	case kind == "device":
		return `Device switching is off for this run: it is locked to device "` + device + `", where the Local System tools already run.` + hint
	case kind == "device-wakeable":
		return `Device switching is off for this run: it is locked to the managed cloud device "` + device + `", which is starting. Its tools answer DEVICE_WAKING until it is online; wait and retry them.` + hint
	case kind == "device-unrouted" && plan.Get("reason") == "bound-device-offline":
		return "Device switching is off for this run: it is locked to the user's bound device, which is offline. Tell the user to reconnect it (LobeHub desktop app or `lh connect`)." + hint
	}
	return ""
}
