package contextengine

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

const pendingResult = "This call is still running in the background and has not returned a result yet. It is not an empty result: its output will be delivered to the turn that started it. Do not repeat the call; tell the user it is still in progress if they ask for it."

func isPending(message object) bool {
	content := message.Get("content")
	s, ok := isString(content)
	return (js.Nullish(content) || ok && js.Trim(s) == "") && obj(message.Get("pluginState")).Get("status") == "pending"
}

// callName is the name the model knows a tool by.
func (e *engine) callName(tool object) string {
	identifier := e.params.current(text(tool.Get("identifier")))
	if identifier == "lobe-skills" {
		// Renamed before LobeHub listed what it renames.
		identifier = "builtin-skills"
	}
	return e.toolName(identifier, text(tool.Get("apiName")), js.AsString(tool.Get("type")))
}

func (e *engine) resultName(message object) any {
	if plugin := message.Get("plugin"); js.Truthy(plugin) {
		return e.callName(obj(plugin))
	}
	return js.Undefined
}

// callArguments makes sure a call has valid JSON for its arguments.
func callArguments(raw any) string {
	arguments := js.AsString(raw)
	if arguments == "" {
		return "{}"
	}
	if _, err := js.Parse(arguments); err == nil {
		return arguments
	}
	if recovered, err := js.ParsePartial(arguments); err == nil {
		switch recovered.(type) {
		case object, []any:
			return string(js.Stringify(recovered))
		}
	}
	return "{}"
}

// toolCalls is ToolCallProcessor.
func (e *engine) toolCalls(s *state) *state {
	supported := e.params.canUseFC
	late := lateDeliveries(s.messages)
	arrivals := map[int][]any{}
	processed, calls, results, delivered := 0, 0, 0, 0
	source := s.messages
	s = s.clone()
	for i, item := range source {
		message := obj(item)
		var next object
		switch before, isLate := late[i]; {
		case isLate:
			arrival := e.lateResult(message)
			if arrival == nil {
				continue
			}
			delivered++
			arrivals[before] = append(arrivals[before], arrival)
			next = e.toolResult(message, supported, true)
		case role(message) == "tool":
			next = e.toolResult(message, supported, isPending(message))
		case role(message) == "assistant":
			next = e.assistantCalls(message, supported)
		}
		if next == nil || next == message {
			continue
		}
		processed++
		s.messages[i] = next
		if role(message) == "assistant" {
			calls += len(list(message.Get("tools")))
		} else {
			results++
		}
	}
	if delivered > 0 {
		var ordered []any
		for i, message := range s.messages {
			ordered = append(append(ordered, arrivals[i]...), message)
		}
		s.messages = append(ordered, arrivals[len(s.messages)]...)
	}
	return marks("lateToolResults", float64(delivered), "toolCallProcessed", float64(processed), "toolCallsConverted", float64(calls),
		"toolMessagesConverted", float64(results), "supportTools", supported)(s)
}

func (e *engine) assistantCalls(message object, supported bool) object {
	tools := list(message.Get("tools"))
	calls, hasCalls := js.AsArray(message.Get("tool_calls"))
	if !supported || len(tools) == 0 && hasCalls && len(calls) == 0 {
		return message.Without("tools", "tool_calls")
	}
	if len(tools) == 0 {
		return message
	}
	converted := make([]any, len(tools))
	for i, item := range tools {
		tool := obj(item)
		if tool == nil {
			return nil
		}
		converted[i] = js.Obj("function", js.Obj("arguments", callArguments(tool.Get("arguments")), "name", e.callName(tool)),
			"id", tool.Get("id"), "thoughtSignature", tool.Get("thoughtSignature"), "type", "function")
	}
	return message.With("tool_calls", converted)
}

func (e *engine) toolResult(message object, supported, pending bool) object {
	content := message.Get("content")
	if pending {
		content = pendingResult
	}
	if !supported {
		return message.With("content", content, "name", js.Undefined, "plugin", js.Undefined, "role", "user", "tool_call_id", js.Undefined)
	}
	return message.With("content", content, "name", e.resultName(message))
}

// lateDeliveries finds the background results that arrived after a request had
// shown the call as pending. Rewriting that place would change what the model
// already saw, so the result goes where it arrived. The value is the index of
// the message it goes before.
func lateDeliveries(messages []any) map[int]int {
	late := map[int]int{}
	for i, item := range messages {
		message := obj(item)
		if role(message) != "tool" || isPending(message) {
			continue
		}
		finished, ok := epochMillis(obj(message.Get("pluginState")).Get("finishedAt"))
		if !ok {
			continue
		}
		sentPending, last := false, i
		for next := i + 1; next < len(messages); next++ {
			later := obj(messages[next])
			meta := obj(later.Get("meta"))
			if meta.Get("systemInjection") == true || meta.Get("virtualLastUser") == true || !js.IsUndefined(meta.Get("injectType")) {
				continue
			}
			created, ok := epochMillis(later.Get("createdAt"))
			if !ok || created > finished {
				continue
			}
			last = next
			if role(later) == "user" && created < finished {
				sentPending = true
			}
		}
		if sentPending {
			late[i] = last + 1
		}
	}
	return late
}

func (e *engine) lateResult(message object) object {
	name := ""
	if n := js.AsString(e.resultName(message)); n != "" {
		name = ` name="` + n + `"`
	}
	open := fmt.Sprintf("<background_tool_result%s tool_call_id=\"%s\">\nThis background call has finished; earlier messages showed it as still running. Its result:", name, text(message.Get("tool_call_id")))
	const end = "</background_tool_result>"
	var content any
	switch body := message.Get("content").(type) {
	case string:
		content = open + "\n" + body + "\n" + end
	case []any:
		content = append(append([]any{textPart(open)}, body...), textPart(end))
	default:
		return nil
	}
	return js.Obj("content", content, "createdAt", obj(message.Get("pluginState")).Get("finishedAt"), "id", text(message.Get("id"))+"-late-result", "role", "user")
}

// dropDisabledCalls is DisabledToolCallFilter.
func (e *engine) dropDisabledCalls(s *state) *state {
	disabled := setOf(e.params.disabledTools)
	if len(disabled.order) == 0 {
		return s
	}
	isDisabled := func(identifier any) bool { return disabled.has[text(first(identifier, ""))] }
	s = s.clone()
	messages, calls := 0, 0
	for i, item := range s.messages {
		message := obj(item)
		if role(message) != "assistant" {
			continue
		}
		next, ids := message, map[string]bool{}
		tools, hasTools := js.AsArray(message.Get("tools"))
		for _, item := range tools {
			if tool := obj(item); isDisabled(tool.Get("identifier")) && js.Truthy(tool.Get("id")) {
				ids[text(tool.Get("id"))] = true
			}
		}
		if before, ok := js.AsArray(message.Get("tool_calls")); ok {
			kept := filter(before, func(call object) bool {
				name := js.AsString(obj(call.Get("function")).Get("name"))
				return !ids[text(first(call.Get("id"), ""))] && !slices.ContainsFunc(disabled.order, func(identifier string) bool {
					return name != "" && (name == identifier || strings.HasPrefix(name, identifier+toolNameSeparator))
				})
			})
			if removed := len(before) - len(kept); removed > 0 {
				calls += removed
				next = withOrWithout(next, "tool_calls", kept)
			}
		}
		if hasTools {
			if kept := filter(tools, func(tool object) bool { return !isDisabled(tool.Get("identifier")) }); len(kept) != len(tools) {
				next = withOrWithout(next, "tools", kept)
			}
		}
		if next != message {
			messages++
			s.messages[i] = next
		}
	}
	return marks("disabledToolCallFilter", js.Obj("filteredAssistantMessages", float64(messages), "filteredToolCalls", float64(calls)))(s)
}

func withOrWithout(message object, key string, items []any) object {
	if len(items) == 0 {
		return message.Without(key)
	}
	return message.With(key, items)
}

func syntheticFailure(reason, hint string, tool any) string {
	failure := js.Obj("error", "Tool call failed", "hint", hint, "reason", reason, "success", false, "synthetic", true)
	if js.Truthy(tool) {
		failure.Set("tool", tool)
	}
	return string(js.Stringify(failure))
}

type caller struct {
	index int
	call  string
}

// pairResults is ToolMessageReorder: every call is followed by its result, and
// a result without its call is dropped.
func pairResults(s *state) *state {
	calls := map[int][]any{}
	callers := map[string][]int{}
	for i, item := range s.messages {
		message := obj(item)
		items, ok := js.AsArray(message.Get("tool_calls"))
		if role(message) != "assistant" || !ok {
			continue
		}
		seen, unique := map[string]bool{}, []any{}
		for _, call := range items {
			id := obj(call).Get("id")
			if !js.Truthy(id) || seen[text(id)] {
				continue
			}
			seen[text(id)] = true
			unique = append(unique, call)
			callers[text(id)] = append(callers[text(id)], i)
		}
		calls[i] = unique
	}
	results, removed := map[caller]object{}, 0
	for i, item := range s.messages {
		message := obj(item)
		if role(message) != "tool" {
			continue
		}
		id := ""
		if js.Truthy(message.Get("tool_call_id")) {
			id = text(message.Get("tool_call_id"))
		}
		answered := func(index int) bool { return results[caller{index, id}] != nil }
		candidates, expected := callers[id], -1
		if parent := message.Get("parentId"); js.Truthy(parent) {
			if at := slices.IndexFunc(candidates, func(index int) bool { return sameValue(obj(s.messages[index]).Get("id"), parent) }); at >= 0 {
				expected = candidates[at]
			}
		}
		if expected < 0 {
			for _, index := range candidates {
				if index < i {
					expected = index
				}
			}
		}
		if expected < 0 {
			if at := slices.IndexFunc(candidates, func(index int) bool { return !answered(index) }); at >= 0 {
				expected = candidates[at]
			}
		}
		if expected < 0 || answered(expected) {
			removed++
			continue
		}
		results[caller{expected, id}] = message
	}

	out, emitted := []any{}, map[string]bool{}
	uniqueID := func(id any) any {
		if !emitted[text(id)] {
			return id
		}
		for n := 2; ; n++ {
			candidate := text(id) + "_" + strconv.Itoa(n)
			if callers[candidate] == nil && !emitted[candidate] {
				return candidate
			}
		}
	}
	for i, item := range s.messages {
		message := obj(item)
		if role(message) == "tool" {
			continue
		}
		own, ok := calls[i]
		if !ok {
			out = append(out, item)
			continue
		}
		sent, changed := make([]any, len(own)), len(own) != len(list(message.Get("tool_calls")))
		for j, item := range own {
			call := obj(item)
			id := uniqueID(call.Get("id"))
			emitted[text(id)] = true
			if sent[j] = item; !sameValue(id, call.Get("id")) {
				sent[j], changed = call.With("id", id), true
			}
		}
		if changed {
			message = message.With("tool_calls", sent)
		}
		out = append(out, message)
		for j, item := range own {
			id, name := obj(sent[j]).Get("id"), obj(obj(item).Get("function")).Get("name")
			result := results[caller{i, text(obj(item).Get("id"))}]
			if result == nil {
				missing := js.Obj("content", syntheticFailure("tool_result_missing", "No result arrived, so whether the call actually executed is unknown; check observable state before retrying tools with side effects.", name))
				if js.Truthy(name) {
					missing.Set("name", name)
				}
				out = append(out, missing.Set("role", "tool").Set("tool_call_id", id))
				continue
			}
			content, failure := result.Get("content"), js.AsString(obj(result.Get("pluginError")).Get("message"))
			usable := false
			switch content := content.(type) {
			case string:
				usable = content != "" || failure == ""
			case []any:
				usable = len(content) > 0
			}
			if !usable {
				if content = failure; failure == "" {
					content = syntheticFailure("tool_result_unusable", "The call returned no readable content and no error message; check the inputs before retrying, as a retry may return the same.", name)
				}
			}
			out = append(out, result.With("content", content, "tool_call_id", id))
		}
	}
	before := len(s.messages)
	s = s.clone()
	s.messages = out
	return marks("toolMessageReorder", js.Obj("originalCount", float64(before), "removedInvalidTools", float64(removed), "reorderedCount", float64(len(out))))(s)
}

func (e *engine) forceFinish(s *state) *state {
	if !js.Truthy(e.params.forceFinish) {
		return s
	}
	s = s.clone()
	s.messages = append(s.messages, js.Obj("content", "You have reached the step or time limit for this run. Write your final response now: summarize what you completed, list what remains unfinished, and recommend the next steps. Do not attempt to use any tools.", "role", "system"))
	return marks("forceFinishInjected", true)(s)
}

// reactionFeedback is ReactionFeedbackProcessor.
func reactionFeedback(s *state) *state {
	s = s.clone()
	count := 0
	var pending []any
	for i, item := range s.messages {
		message := obj(item)
		if role(message) == "assistant" {
			for _, reaction := range list(obj(message.Get("metadata")).Get("reactions")) {
				if emoji := obj(reaction).Get("emoji"); js.Truthy(emoji) {
					pending = append(pending, emoji)
				}
			}
		}
		if role(message) == "user" && pending != nil {
			if content, ok := isString(message.Get("content")); ok {
				s.messages[i] = message.With("content", "[User Feedback Emoji: "+js.Join(pending, " ")+"]\n\n"+content)
				count += len(pending)
			}
			pending = nil
		}
	}
	return marks("reactionFeedbackProcessed", float64(count))(s)
}

var xmlSender = strings.NewReplacer("&", "&amp;", `"`, "&quot;", "<", "&lt;")

// agentSenders is AgentSenderMessageProcessor: it says when a user message
// comes from another agent.
func (e *engine) agentSenders(s *state) *state {
	canReply := hasManifest(e.params.manifests, localSystem) || hasManifest(e.params.manifests, cloudSandbox) ||
		hasManifest(e.availableTools(), localSystem) || hasManifest(e.availableTools(), cloudSandbox)
	s = s.clone()
	count := 0
	for i, item := range s.messages {
		message := obj(item)
		sender := obj(obj(message.Get("metadata")).Get("agentSender"))
		content, ok := isString(message.Get("content"))
		if role(message) != "user" || !js.Truthy(sender.Get("agentId")) || !ok {
			continue
		}
		id := message.Get("id")
		var attributes []string
		for _, attribute := range []struct {
			name  string
			value any
		}{{"name", first(sender.Get("name"), sender.Get("title"))}, {"agent_id", sender.Get("agentId")}, {"topic_id", sender.Get("topicId")}, {"message_id", id}} {
			if js.Truthy(attribute.value) {
				attributes = append(attributes, attribute.name+`="`+xmlSender.Replace(text(attribute.value))+`"`)
			}
		}
		instruction := "Sent by another agent, not typed by the user. You cannot run commands here, so you cannot answer that agent directly and your response stays in this conversation: if it needs an answer, tell the user so they can pass it on."
		switch {
		case !js.Truthy(sender.Get("topicId")):
			instruction = "Sent by another agent, not typed by the user. Its conversation cannot be reached from here, so tell the user if it needs an answer."
		case canReply:
			instruction = fmt.Sprintf("Sent by another agent, not typed by the user. To answer that agent, run `lh message reply %s -c \"<your reply>\"`: the reply wakes its conversation. Your own response here is not delivered to it.", text(id))
		}
		s.messages[i] = message.With("content", "<agent_sender "+strings.Join(attributes, " ")+">"+instruction+"</agent_sender>\n\n"+content)
		count++
	}
	return marks("agentSenderMessagesProcessed", float64(count))(s)
}

// cleanMessages is MessageCleanupProcessor: only what a request may hold is
// left.
func cleanMessages(s *state) *state {
	s = s.clone()
	cleaned := 0
	for i, item := range s.messages {
		message := obj(item)
		next := js.Obj("content", message.Get("content"))
		switch role(message) {
		case "system", "user":
			next.Set("role", message.Get("role"))
		case "assistant":
			copyTruthy(next, message, "model", "provider", "role", "tool_calls", "reasoning")
		case "tool":
			next.Set("role", message.Get("role")).Set("tool_call_id", message.Get("tool_call_id"))
			copyTruthy(next, message, "name")
			if len(list(message.Get("toolsAdded"))) > 0 {
				copyTruthy(next, message, "toolsAdded")
			}
			copyTruthy(next, message, "toolActivationPlan")
		default:
			continue
		}
		s.messages[i] = next
		cleaned++
	}
	return marks("messageCleanup", js.Obj("cleanedCount", float64(cleaned), "totalMessages", float64(len(s.messages))))(s)
}
