package engine

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"time"

	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	cloudSandbox = "lobe-cloud-sandbox"
	// skillsTool runs its commands in the sandbox when the run has no device.
	skillsTool  = "builtin-skills"
	channelTool = "lobe-channel"
)

// describesSandbox reports whether the request tells the model of the sandbox.
func (t *turn) describesSandbox(offer *agentruntime.ToolOffer) bool {
	return slices.Contains(offer.Enabled, any(cloudSandbox)) || t.plan.device.GetId() == "" && slices.Contains(offer.Enabled, any(skillsTool))
}

// opening reports whether the request is the one the start was made for.
func (t *turn) opening(summary bool) bool {
	return !summary && t.Steps == 1 && len(t.talk.Rows) == 0 && !t.replanned()
}

// sentByHost reports whether the request is the one LobeHub assembled itself.
func (t *turn) sentByHost(summary bool) bool {
	return t.plan.start.GetContext().GetFirstMessagesJson() != "" && t.opening(summary)
}

// justCollected reports whether the host looked at everything for this request,
// whoever assembles it.
func (t *turn) justCollected(summary bool) bool {
	return t.sentByHost(summary) || t.plan.start.GetContext().GetFresh() && t.opening(summary)
}

// showsLive reports whether the request has placeholders whose values change
// without a call of the turn.
func (t *turn) showsLive(filled map[string]bool) bool {
	return slices.ContainsFunc(list(obj(t.plan.materials.Get("live")).Get("variables")), func(name any) bool { return filled[str(name)] })
}

var (
	topicTag    = regexp.MustCompile(`refer\\?_topic|topic_reference_context`)
	documentTag = regexp.MustCompile(`refer\\?_document|document_reference_context`)
)

// shown adds to the question what the request shows of the things that change
// without a call of the turn. The previous engine looked all of them up for
// every request. Nobody needs to know what the model does not see, and nobody
// reads the conversation for it: the question has the few parts that matter.
func (t *turn) shown(arguments object, messages []any, params object) {
	live, input := obj(t.plan.materials.Get("live")), t.plan.input()
	if live == nil {
		return
	}
	facts := slices.Clone(list(live.Get("always")))
	add := func(name string, shown bool) {
		// A fact that is gone, or could not be read, may be back.
		if shown || t.Shown[name] {
			if t.Shown == nil {
				t.Shown = map[string]bool{}
			}
			t.Shown[name] = true
			facts = append(facts, name)
		}
	}
	has := func(name string, fields ...string) bool {
		value := obj(input.Get(name))
		return value != nil && (len(fields) == 0 || slices.ContainsFunc(fields, func(field string) bool {
			// An empty list is not shown.
			some, isList := value.Get(field).([]any)
			return js.Truthy(value.Get(field)) && (!isList || len(some) > 0)
		}))
	}
	agent, prompt := params.Get("enableAgentMode") != false, input.Get("runtimePrompt") != "none"
	language := obj(obj(input.Get("contextReplay")).Get("runtimeContext")).Get("replyLanguage")
	add("additionalVariables", t.filled || js.Truthy(language))
	add("agentAccountContext", prompt && agent && has("agentAccountContext"))
	add("agentBuilderContext", prompt && has("agentBuilderContext"))
	// The list of the others is made once for the run.
	add("agentDocuments", agent && slices.ContainsFunc(list(input.Get("agentDocuments")), func(d any) bool { return obj(d).Get("policyLoad") == "always" }))
	// The rest of it is about the agent itself and what the user mentioned.
	add("agentManagementContext", prompt && agent && has("agentManagementContext", "availableAgents", "availablePlugins", "availableProviders"))
	add("groupAgentBuilderContext", prompt && has("groupAgentBuilderContext"))
	add("planTodo", has("planTodo", "plan"))
	add("workspaceContext", prompt && has("workspaceContext", "workspace"))

	reads := contextengine.DocumentReads(messages)
	if len(reads) > 0 {
		facts = append(facts, "revokedDocumentReads")
		arguments.Set("documentReads", reads)
	}
	last, content := -1, func(i int) string { text, _ := obj(messages[i]).Get("content").(string); return text }
	for i, message := range messages {
		if obj(message).Get("role") == "user" {
			last = i
		}
	}
	names := func(tag *regexp.Regexp) bool {
		// What older messages name is in what their requests added.
		if obj(input.Get("contextReplay")) != nil {
			return last >= 0 && tag.MatchString(content(last))
		}
		return slices.ContainsFunc(messages, func(m any) bool { text, _ := obj(m).Get("content").(string); return tag.MatchString(text) })
	}
	topics, documents := names(topicTag), names(documentTag)
	if topics {
		facts = append(facts, "topicReferences")
	}
	if documents {
		facts = append(facts, "documentReferences")
	}
	if topics || documents {
		referring := []any{}
		for i, message := range messages {
			if text := content(i); i == last || topicTag.MatchString(text) || documentTag.MatchString(text) {
				referring = append(referring, js.Obj("content", text, "role", obj(message).Get("role")))
			}
		}
		arguments.Set("referring", referring)
	}
	if len(facts) > 0 {
		arguments.Set("facts", facts)
	}
}

// look asks the host for what may have changed without a call of the turn,
// where the previous engine looked it up for every request: the sandbox while
// the request describes it, what else the request shows of such things, and
// after a summary the documents and skills. It reports whether anything did.
func (t *turn) look(ctx context.Context, messages []any, summary bool, offer *agentruntime.ToolOffer, params object) (bool, error) {
	last := obj(t.plan.materials.Get("lookup"))
	if last == nil || t.trial != nil || t.justCollected(summary) {
		return false, nil
	}
	group, before, user := object(nil), object(nil), object(nil)
	model := t.model()
	cacheAware := (model.Provider == "anthropic" || model.Provider == "bedrock") && obj(params.Get("resolvedExtendParams")).Get("enabledContextCaching") != false
	var previous object
	lastUser := -1
	for i, item := range messages {
		m := obj(item)
		if cacheAware {
			if r := contextengine.PromptRole(m); r == "" {
				continue
			} else if r != m.Get("role") {
				m = m.With("role", r)
			}
		}
		switch m.Get("role") {
		case "compressedGroup":
			group = m
		case "user":
			before, user, lastUser = previous, m, i
		}
		previous = m
	}
	relist := str(last.Get("compressionId")) != str(group.Get("id"))
	arguments := js.Obj("enabledToolIds", append([]any{}, offer.Enabled...))
	t.shown(arguments, messages, params)
	if !relist && !t.describesSandbox(offer) && !arguments.Has("facts") {
		return false, nil
	}
	enabled := t.plan.input().Get("enableHistoryCount")
	shown, err := contextengine.SliceMessages(messages, js.Truthy(enabled), params.Get("historyCount"))
	if err != nil {
		return false, buildFailed(ctx, err)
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
		if id := obj(message).Get("id"); obj(message).Get("role") == "user" && js.Truthy(id) {
			visible = append(visible, id)
		}
	}
	if cacheAware && lastUser > 0 {
		if window, _ := contextengine.CacheWindow(messages[:lastUser], user, model.ID, model.Provider); window != nil {
			arguments.Set("cacheTtlMs", *window)
		}
	}
	arguments.Set("messages", near).Set("visibleMessageIds", visible)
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
	err = t.question(ctx, func(ctx context.Context) (err error) {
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
			return true, t.amended(ctx, string(js.Stringify(patch)))
		}
		return false, nil
	case !refusedForGood(err):
		return false, err
	}
	t.log.Warn("the host does not look again, the last answer counts", "error", err)
	return false, nil
}

// withSandbox tells the model of the sandbox, if the request describes it.
func (t *turn) withSandbox(input object, offer *agentruntime.ToolOffer) {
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
			atTheEnd(input, tail)
		}
	}
	variables.Set("sandbox_enabled", js.ToString(slices.Contains(offer.Enabled, any(cloudSandbox))))
	input.Set("additionalVariables", variables)
}

// withReminder tells a run in a Channel to let the person hear from it. The
// host says when such a run started.
func (t *turn) withReminder(input object, offer *agentruntime.ToolOffer, messages []any) bool {
	run := obj(t.plan.materials.Get("channelRun"))
	if run == nil || t.Forced != "" {
		return false
	}
	manifest := obj(offer.Prompt.Get(channelTool))
	reminder := contextengine.ProgressReminder(manifest, messages, float64(t.millis()), run.Get("startedAt"))
	if reminder == nil {
		return false
	}
	atTheEnd(input, reminder)
	return true
}

// withRepeatGuardReminder appends an ephemeral virtual_tail reminder when recent
// tool results crossed a soft repeat threshold or compression folded active streak notes.
func (t *turn) withRepeatGuardReminder(input object, messages []any, summary bool) bool {
	if summary || t.Forced != "" {
		return false
	}
	reminder := agentruntime.RepeatGuardReminder(t.Guard, messages)
	if reminder == nil {
		return false
	}
	atTheEnd(input, reminder)
	return true
}

// atTheEnd adds a context behind those of the run.
func atTheEnd(input, added object) {
	input.Set("additionalContexts", append(slices.Clone(list(input.Get("additionalContexts"))), added))
}

// withoutHidden leaves out the files of the agent that this conversation may
// not use, as other people see it. The host names them before every request.
func withoutHidden(input object) {
	if !input.Has("hiddenFiles") {
		return
	}
	hidden, knowledge := list(input.Get("hiddenFiles")), obj(input.Get("knowledge"))
	open := slices.DeleteFunc(slices.Clone(list(knowledge.Get("fileContents"))), func(file any) bool {
		return slices.Contains(hidden, obj(file).Get("fileId"))
	})
	input.Set("hiddenFiles", js.Undefined).Set("knowledge", js.Obj().Assign(knowledge).Set("fileContents", open))
}
