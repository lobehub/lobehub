package engine

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/loop/contextengine"
	"github.com/lobehub/lobehub/go/loop/rules"
)

const (
	cloudSandbox = "lobe-cloud-sandbox"
	// skillsTool runs its commands in the sandbox when the run has no device.
	skillsTool = "builtin-skills"
)

// describesSandbox reports whether the request tells the model of the sandbox.
func (t *turn) describesSandbox(offer *rules.ToolOffer) bool {
	return slices.Contains(offer.Enabled, any(cloudSandbox)) || t.plan.device.GetId() == "" && slices.Contains(offer.Enabled, any(skillsTool))
}

// sentByHost reports whether the request is the one LobeHub assembled itself.
func (t *turn) sentByHost(summary bool) bool {
	return t.plan.start.GetContext().GetFirstMessagesJson() != "" && !summary && t.Steps == 1 && len(t.talk.Rows) == 0 && !t.replanned()
}

// look asks the host for what may have changed without a call of the turn,
// where the previous engine looked it up for every request: the sandbox while
// the request describes it, and after a summary the documents and skills.
func (t *turn) look(ctx context.Context, messages []any, summary bool, offer *rules.ToolOffer, params object) error {
	last := obj(t.plan.materials.Get("lookup"))
	if last == nil || t.trial != nil || t.sentByHost(summary) {
		return nil
	}
	group, before, user := object(nil), object(nil), object(nil)
	for i, item := range messages {
		switch obj(item).Get("role") {
		case "compressedGroup":
			group = obj(item)
		case "user":
			before, user = nil, obj(item)
			if i > 0 {
				before = obj(messages[i-1])
			}
		}
	}
	relist := str(last.Get("compressionId")) != str(group.Get("id"))
	if !relist && !t.describesSandbox(offer) {
		return nil
	}
	enabled := t.plan.input().Get("enableHistoryCount")
	shown, err := contextengine.SliceMessages(messages, js.Truthy(enabled), params.Get("historyCount"))
	if err != nil {
		return buildFailed(ctx, err)
	}
	near, visible := []any{}, []any{}
	for _, message := range []object{group, before, user} {
		if message == nil || message == group && len(near) > 0 {
			continue
		}
		one := js.Obj("id", message.Get("id"), "role", message.Get("role"))
		if at := message.Get("createdAt"); !js.Nullish(at) {
			one.Set("createdAt", at)
		}
		near = append(near, one)
	}
	for _, message := range shown {
		if obj(message).Get("role") == "user" {
			visible = append(visible, obj(message).Get("id"))
		}
	}
	arguments := js.Obj("enabledToolIds", append([]any{}, offer.Enabled...), "messages", near, "visibleMessageIds", visible)
	if sandbox := obj(t.plan.materials.Get("sandbox")); sandbox != nil {
		arguments.Set("sandbox", sandbox)
	}
	if relist {
		activated := []any{}
		for _, skill := range list(obj(t.plan.input().Get("skillsConfig")).Get("enabledSkills")) {
			if js.Truthy(obj(skill).Get("activated")) {
				activated = append(activated, skill)
			}
		}
		arguments.Set("relist", js.Obj("activatedSkills", activated, "agentMode", params.Get("enableAgentMode") != false))
	}

	var state object
	var refused *internalError
	err = t.insist(ctx, func(ctx context.Context) (err error) {
		state, err = t.askHost(ctx, "look_again", arguments, 25*time.Second, t.runsOn())
		if errors.As(err, &refused) {
			// Only a host from before this question answers it like a tool.
			return nil
		}
		return err
	})
	switch {
	case err == nil && refused != nil:
		err = refused
	case err == nil:
		if patch := obj(state.Get("materialsPatch")); patch.Len() > 0 {
			return t.amended(ctx, string(js.Stringify(patch)))
		}
		return nil
	case !refusedForGood(err):
		return err
	}
	t.log.Warn("the host does not look again, the last answer counts", "error", err)
	return nil
}

// withSandbox tells the model of the sandbox, if the request describes it.
func (t *turn) withSandbox(input object, offer *rules.ToolOffer) {
	found := obj(t.plan.materials.Get("sandbox"))
	if found == nil {
		return
	}
	variables := js.Obj().Assign(obj(input.Get("additionalVariables"))).Set("sandbox_uploaded_files", "")
	if t.describesSandbox(offer) {
		variables.Assign(obj(found.Get("variables")))
		if changes := obj(found.Get("changes")); changes != nil {
			input.Set("sandboxChanges", changes)
		}
		if tail := obj(found.Get("tail")); tail != nil {
			// Behind the contexts of the run.
			input.Set("additionalContexts", append(slices.Clone(list(input.Get("additionalContexts"))), tail))
		}
	}
	variables.Set("sandbox_enabled", js.ToString(slices.Contains(offer.Enabled, any(cloudSandbox))))
	input.Set("additionalVariables", variables)
}
