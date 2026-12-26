package contextengine

import (
	"context"
	"slices"

	"github.com/lobehub/lobehub/go/agent/js"
)

// StripReasoning removes the reasoning earlier answers were stored with, for
// models that must not get it back.
func StripReasoning(messages []any) []any {
	out, changed := stripAll(messages)
	if !changed {
		return messages
	}
	return out
}

func stripAll(messages []any) (out []any, changed bool) {
	out = make([]any, len(messages))
	for i, item := range messages {
		message, own := obj(item), false
		if message == nil {
			out[i] = item
			continue
		}
		next := message
		if message.Has("reasoning") {
			next, own = message.Without("reasoning"), true
		}
		for _, key := range []string{"children", "members"} {
			nested, ok := js.AsArray(message.Get(key))
			if !ok {
				continue
			}
			if stripped, changed := stripAll(nested); changed {
				next, own = next.With(key, stripped), true
			}
		}
		out[i], changed = next, changed || own
	}
	return out, changed
}

const todoReminderInterval = 10

// InjectTodos tells whether a step repeats the todo list: right after the model
// changed it and every tenth step. It is `planTodo.injectTodos` of the input.
func InjectTodos(messages []any, step int) bool {
	if step%todoReminderInterval == 0 {
		return true
	}
	for _, item := range slices.Backward(messages) {
		message := obj(item)
		if role(message) != "tool" {
			return false
		}
		plugin := obj(message.Get("plugin"))
		if plugin.Get("identifier") == "lobe-agent" {
			switch plugin.Get("apiName") {
			case "clearTodos", "createTodos", "updateTodos":
				return true
			}
		}
	}
	return false
}

// Activations is what a run knows about tools the model switched on.
type Activations struct {
	// Steps is `activatedStepTools` of the run: id and afterToolCallId.
	Steps []any
	// InitialToolIDs are the tools the run started with, nil when unknown.
	InitialToolIDs []any
}

const agentEmail = "builtin-agent-mail"

// ToolActivationContext describes the tools activated since the run started,
// so that a request can declare them where that happened. messages is what
// Build returned for input. It is nil when the request cannot do that.
func ToolActivationContext(ctx context.Context, input Input, env Env, run Activations, messages []any) (*js.Object, error) {
	if !js.Nullish(input.Get("contextReplay")) {
		return replayedContext(messages), nil
	}
	tools := obj(input.Get("toolsConfig"))
	enabled, manifests := list(tools.Get("tools")), list(tools.Get("manifests"))
	if run.InitialToolIDs == nil || !slices.Contains(enabled, any(activator)) || len(run.Steps) == 0 ||
		js.Truthy(obj(input.Get("evalContext")).Get("sessionDate")) {
		return nil, nil
	}
	e := &engine{env: env, now: float64(env.Now.UnixMilli())}
	if err := e.read(input); err != nil {
		return nil, err
	}
	variables := *e.variables
	variables.lenient = true
	visible := map[any]bool{}
	for _, item := range messages {
		if message := obj(item); role(message) == "tool" {
			visible[message.Get("tool_call_id")] = true
		}
	}
	additions, deferred := []any{}, map[any]bool{}
	for _, item := range run.Steps {
		step := obj(item)
		id, after := step.Get("id"), step.Get("afterToolCallId")
		manifest := find(manifests, func(m object) bool { return m.Get("identifier") == id })
		if !js.Truthy(after) || !visible[after] || manifest == nil || slices.Contains(run.InitialToolIDs, id) {
			continue
		}
		// Account access also changes the identity in the system prompt.
		if account := obj(input.Get("agentAccountContext")); id == agentEmail && account != nil {
			unread, _ := number(obj(account.Get("inbox")).Get("unreadCount"))
			if len(list(account.Get("accounts"))) > 0 || unread > 0 {
				return nil, nil
			}
		}
		names := e.toolNames([]any{manifest})
		if names == nil {
			names = []any{}
		}
		additions = append(additions, js.Obj("afterToolCallId", after,
			"instructions", variables.fill(toolInstructions([]any{manifest})), "names", names))
		deferred[id] = true
	}
	if len(additions) == 0 {
		return js.Obj("additions", additions), nil
	}
	before := tools.With("tools", slices.DeleteFunc(slices.Clone(enabled), func(id any) bool { return deferred[id] }),
		"manifests", filter(manifests, func(m object) bool { return !deferred[m.Get("identifier")] }))
	baseline, err := Build(ctx, input.With("toolsConfig", before), env)
	if err != nil {
		return nil, err
	}
	current, ok := systemText(messages)
	initial, known := systemText(baseline.Messages)
	if !ok || !known {
		return nil, nil
	}
	return js.Obj("additions", additions, "system", js.Obj("current", current, "initial", initial)), nil
}

func replayedContext(messages []any) object {
	message := find(messages, func(m object) bool { return role(m) == "tool" && js.Truthy(m.Get("toolActivationPlan")) })
	if message == nil {
		return nil
	}
	additions := []any{}
	for _, item := range list(obj(message.Get("toolActivationPlan")).Get("results")) {
		result := obj(item)
		additions = append(additions, js.Obj("afterToolCallId", result.Get("callId"), "instructions", "",
			"names", result.Get("toolNames"), "definitionRevisions", result.Get("definitionRevisions")))
	}
	return js.Obj("additions", additions)
}

func systemText(messages []any) (string, bool) {
	if len(messages) == 0 || role(obj(messages[0])) != "system" {
		return "", false
	}
	return isString(obj(messages[0]).Get("content"))
}
