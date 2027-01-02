package contextengine

import (
	"fmt"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// flattenStages turn the grouped messages of the app into plain ones and give
// every message a role the model knows.
func (e *engine) flattenStages() []stage {
	return []stage{
		plain("SubAgentResultMessageProcessor", subAgentResults),
		plain("InputTemplateProcessor", e.inputTemplate),
		plain("AgentCouncilFlattenProcessor", flattenCouncils),
		plain("GroupMessageFlattenProcessor", flattenGroups),
		plain("TasksFlattenProcessor", flattenTasks),
		plain("TaskMessageProcessor", taskMessages),
		plain("PlaceholderMessageFilterProcessor", dropPlaceholders),
		plain("VerifyMessageProcessor", verifyMessages),
		plain("TaskCallbackMessageProcessor", taskCallbacks),
		plain("RevokedDocumentResultFilter", e.withholdRevoked),
		plain("SupervisorRoleRestoreProcessor", supervisorRoles),
		plain("CompressedGroupRoleTransformProcessor", compressedGroups),
	}
}

func subAgentResults(s *state) *state {
	s = s.clone()
	wrapped := 0
	for i, item := range s.messages {
		message := obj(item)
		sender := obj(obj(message.Get("metadata")).Get("subAgentCallback"))
		content, ok := isString(message.Get("content"))
		if role(message) != "user" || sender == nil || !ok {
			continue
		}
		wrapped++
		s.messages[i] = message.With("content", fmt.Sprintf("<sub_agent_result id=\"%s\" name=\"%s\" status=\"%s\">\n%s\n</sub_agent_result>",
			escapeXMLAttr(sender.Get("threadId")), escapeXMLAttr(sender.Get("name")), text(sender.Get("status")), js.Trim(content)))
	}
	return marks("subAgentResultMessagesWrapped", float64(wrapped))(s)
}

var textPlaceholder = js.MustRegexp(`\{\{\s*text\s*\}\}`, false)

func (e *engine) inputTemplate(s *state) *state {
	template := js.AsString(e.params.inputTemplate)
	if template == "" {
		return s
	}
	var parts []string
	at := 0
	for _, m := range textPlaceholder.All(template) {
		parts = append(parts, js.Slice(template, at, m.Start))
		at = m.End
	}
	parts = append(parts, js.Slice(template, at, js.Units(template)))
	s = s.clone()
	count := 0
	for i, item := range s.messages {
		message := obj(item)
		content, ok := isString(message.Get("content"))
		if role(message) != "user" || js.Truthy(obj(message.Get("metadata")).Get("subAgentCallback")) || !ok {
			continue
		}
		if filled := strings.Join(parts, content); filled != content {
			s.messages[i] = message.With("content", filled)
			count++
		}
	}
	return marks("inputTemplateProcessed", float64(count))(s)
}

func toolCallFields(tool object) object {
	return js.Obj("apiName", tool.Get("apiName"), "arguments", tool.Get("arguments"), "id", tool.Get("id"),
		"identifier", tool.Get("identifier"), "type", tool.Get("type"))
}

// copyTruthy copies the fields that have a value.
func copyTruthy(to, from object, keys ...string) {
	for _, key := range keys {
		if value := from.Get(key); js.Truthy(value) {
			to.Set(key, value)
		}
	}
}

// copyAnswer copies what the model produced besides text. One chain can span a
// model switch: with ownSource an answer names the model it is of.
func copyAnswer(to, from object, ownSource bool) {
	if tools := list(from.Get("tools")); len(tools) > 0 {
		calls := make([]any, len(tools))
		for i, tool := range tools {
			calls[i] = toolCallFields(obj(tool))
		}
		to.Set("tools", calls)
	}
	copyTruthy(to, from, "reasoning")
	if ownSource {
		copyTruthy(to, from, "model", "provider")
	}
	copyTruthy(to, from, "error")
	if images := list(from.Get("imageList")); len(images) > 0 {
		to.Set("imageList", from.Get("imageList"))
	}
}

// toolResultMessage builds the tool message for a result kept inside a call.
func toolResultMessage(tool object, createdAt, meta, updatedAt any) object {
	result := obj(tool.Get("result"))
	return js.Obj("content", result.Get("content"), "createdAt", createdAt, "id", result.Get("id"), "meta", meta,
		"plugin", toolCallFields(tool), "pluginError", or(result.Get("error"), js.Undefined), "pluginState", or(result.Get("state"), js.Undefined),
		"role", "tool", "tool_call_id", tool.Get("id"), "updatedAt", updatedAt)
}

func flattenCouncils(s *state) *state {
	councils, assistants, tools := 0, 0, 0
	out := []any{}
	for _, item := range s.messages {
		council := obj(item)
		if role(council) != "agentCouncil" || !js.Truthy(council.Get("members")) {
			out = append(out, item)
			continue
		}
		members := list(council.Get("members"))
		if len(members) == 0 {
			continue
		}
		councils++
		parent := obj(council.Get("extra")).Get("parentMessageId")
		for _, item := range members {
			member := obj(item)
			created, updated := or(member.Get("createdAt"), council.Get("createdAt")), or(member.Get("updatedAt"), council.Get("updatedAt"))
			meta := or(member.Get("meta"), council.Get("meta"))
			place := func(message object) object {
				if js.Truthy(parent) {
					message.Set("parentId", parent)
				}
				copyTruthy(message, member, "parentId", "threadId", "groupId", "topicId")
				return message
			}
			answers := []any{item}
			if role(member) == "assistantGroup" && js.Truthy(member.Get("children")) {
				answers = list(member.Get("children"))
			}
			for _, item := range answers {
				answer := obj(item)
				message := js.Obj("content", or(answer.Get("content"), ""), "createdAt", created, "id", answer.Get("id"),
					"metadata", answer.Get("metadata"), "meta", meta, "role", "assistant", "updatedAt", updated)
				copyTruthy(message, member, "agentId")
				for _, key := range []string{"model", "provider"} {
					if value := js.Coalesce(answer.Get(key), member.Get(key)); js.Truthy(value) {
						message.Set(key, value)
					}
				}
				copyAnswer(message, answer, false)
				out = append(out, place(message))
				assistants++
				for _, item := range list(answer.Get("tools")) {
					if tool := obj(item); js.Truthy(tool.Get("result")) {
						out = append(out, place(toolResultMessage(tool, created, meta, updated)))
						tools++
					}
				}
			}
		}
	}
	s = s.clone()
	s.messages = out
	return marks("agentCouncilFlattenProcessed", float64(councils), "agentCouncilMessagesFlattened", float64(councils),
		"agentCouncilAssistantMessagesCreated", float64(assistants), "agentCouncilToolMessagesCreated", float64(tools))(s)
}

func flattenGroups(s *state) *state {
	groups, assistants, tools := 0, 0, 0
	out := []any{}
	for _, item := range s.messages {
		group := obj(item)
		if role(group) != "assistantGroup" && role(group) != "supervisor" || !js.Truthy(group.Get("children")) {
			out = append(out, item)
			continue
		}
		children := list(group.Get("children"))
		if len(children) == 0 {
			continue
		}
		groups++
		for _, item := range children {
			child := obj(item)
			message := js.Obj("content", or(child.Get("content"), ""), "createdAt", first(child.Get("createdAt"), group.Get("createdAt")),
				"id", child.Get("id"), "metadata", child.Get("metadata"), "meta", group.Get("meta"), "role", "assistant", "updatedAt", group.Get("updatedAt"))
			copyAnswer(message, child, true)
			copyTruthy(message, group, "parentId", "threadId", "groupId", "agentId", "targetId", "topicId")
			out = append(out, message)
			assistants++
			for _, item := range list(child.Get("tools")) {
				tool := obj(item)
				if !js.Truthy(tool.Get("result")) {
					continue
				}
				result := toolResultMessage(tool, first(obj(tool.Get("result")).Get("createdAt"), group.Get("createdAt")), group.Get("meta"), group.Get("updatedAt"))
				copyTruthy(result, group, "parentId", "threadId", "groupId", "topicId")
				out = append(out, result)
				tools++
			}
		}
	}
	s = s.clone()
	s.messages = out
	return marks("groupMessagesFlattenProcessed", float64(groups), "groupMessagesFlattened", float64(groups),
		"assistantMessagesCreated", float64(assistants), "toolMessagesCreated", float64(tools))(s)
}

func flattenTasks(s *state) *state {
	groups, created := 0, 0
	out := []any{}
	for _, item := range s.messages {
		group := obj(item)
		if role(group) != "tasks" && role(group) != "groupTasks" || !js.Truthy(group.Get("tasks")) {
			out = append(out, item)
			continue
		}
		tasks := list(group.Get("tasks"))
		if len(tasks) == 0 {
			continue
		}
		groups++
		for _, item := range tasks {
			task := obj(item).With("role", "task")
			for _, key := range []string{"parentId", "threadId", "groupId", "topicId"} {
				if !js.Truthy(task.Get(key)) {
					copyTruthy(task, group, key)
				}
			}
			out = append(out, task)
			created++
		}
	}
	s = s.clone()
	s.messages = out
	return marks("tasksFlattenProcessed", float64(groups), "tasksMessagesFlattened", float64(groups), "taskMessagesCreated", float64(created))(s)
}

const taskTemplate = "[Task Result from {{agentName}}]\n\n**Task Instruction:**\n{{instruction}}\n\n**Task Result:**\n{{content}}"

func taskMessages(s *state) *state {
	s = s.clone()
	count := 0
	for i, item := range s.messages {
		message := obj(item)
		if role(message) != "task" {
			continue
		}
		count++
		content := or(message.Get("content"), "")
		if instruction := obj(message.Get("metadata")).Get("instruction"); js.Truthy(instruction) {
			agent := or(message.Get("agentName"), obj(message.Get("meta")).Get("avatar"), "Sub Agent")
			filled := js.ReplaceAll(taskTemplate, "{{agentName}}", text(agent))
			filled = js.ReplaceAll(filled, "{{instruction}}", text(instruction))
			content = js.ReplaceAll(filled, "{{content}}", text(content))
		}
		s.messages[i] = message.With("content", content, "role", "assistant")
	}
	return marks("taskMessagesProcessed", float64(count))(s)
}

var nestedMessages = map[string]string{
	"agentCouncil": "members", "assistantGroup": "children", "groupTasks": "tasks", "supervisor": "children", "tasks": "tasks",
}

func isPlaceholder(message object) bool {
	if role(message) != "assistant" {
		return false
	}
	for _, key := range []string{"tools", "tool_calls"} {
		if _, ok := js.AsArray(message.Get(key)); ok {
			return false
		}
	}
	reasoning := obj(message.Get("reasoning"))
	if js.Truthy(reasoning.Get("content")) || js.Truthy(reasoning.Get("signature")) || len(list(reasoning.Get("responseItems"))) > 0 {
		return false
	}
	for _, key := range []string{"imageList", "videoList", "audioList", "fileList"} {
		if len(list(message.Get(key))) > 0 {
			return false
		}
	}
	content, ok := isString(message.Get("content"))
	if !ok {
		return js.Nullish(message.Get("content"))
	}
	content = js.Trim(content)
	return content == "" || content == "..."
}

// pruneGroup drops the messages of a group that never got an answer. It
// returns nil for a group with nothing left.
func pruneGroup(message object) (object, int) {
	field := nestedMessages[role(message)]
	children := list(message.Get(field))
	if field == "" || len(children) == 0 {
		return message, 0
	}
	removed := 0
	var kept []any
	for _, item := range children {
		child, count := pruneGroup(obj(item))
		removed += count
		if child == nil {
			continue
		}
		if kind := first(child.Get("role"), "assistant"); (kind == "assistant" || kind == "task") && isPlaceholder(child.With("role", "assistant")) {
			removed++
			continue
		}
		kept = append(kept, child)
	}
	if removed == 0 {
		return message, 0
	}
	if kept == nil {
		return nil, removed + 1
	}
	return message.With(field, kept), removed
}

// dropPlaceholders is PlaceholderMessageFilterProcessor.
func dropPlaceholders(s *state) *state {
	out, removed := []any{}, 0
	for _, item := range s.messages {
		message, count := pruneGroup(obj(item))
		removed += count
		if message == nil {
			continue
		}
		if isPlaceholder(message) {
			removed++
			continue
		}
		out = append(out, message)
	}
	s = s.clone()
	s.messages = out
	before, _ := number(obj(s.metadata.Get("placeholderMessageFilter")).Get("removedCount"))
	return marks("placeholderMessageFilter", js.Obj("removedCount", before+float64(removed)))(s)
}

func verifyMessages(s *state) *state {
	out, surfaced := []any{}, 0
	for _, item := range s.messages {
		message := obj(item)
		if role(message) == "verify" {
			content := trimmed(message.Get("content"))
			if content == "" {
				continue
			}
			surfaced++
			message = message.With("content", "<delivery_check_feedback>\n"+content+"\n</delivery_check_feedback>", "role", "user")
		}
		out = append(out, message)
	}
	removed := len(s.messages) - len(out)
	s = s.clone()
	s.messages = out
	return marks("verifyMessagesRemoved", float64(removed), "verifyFeedbackSurfaced", float64(surfaced))(s)
}

func taskCallbacks(s *state) *state {
	out, surfaced := []any{}, 0
	for _, item := range s.messages {
		message := obj(item)
		if role(message) == "taskCallback" {
			content := trimmed(message.Get("content"))
			if content == "" {
				continue
			}
			surfaced++
			callback := obj(obj(message.Get("metadata")).Get("taskCallback"))
			id := ""
			if js.Truthy(callback.Get("taskId")) {
				id = ` id="` + text(callback.Get("taskId")) + `"`
			}
			message = message.With("content", fmt.Sprintf("<task_result task=\"%s\"%s status=\"%s\">\n%s\n</task_result>",
				text(first(callback.Get("identifier"), "task")), id, text(first(callback.Get("reason"), "done")), content), "role", "user")
		}
		out = append(out, message)
	}
	s = s.clone()
	s.messages = out
	return marks("taskCallbackMessagesSurfaced", float64(surfaced))(s)
}

func supervisorRoles(s *state) *state {
	s = s.clone()
	count := 0
	for i, item := range s.messages {
		if message := obj(item); role(message) == "supervisor" {
			s.messages[i] = message.With("role", "assistant")
			count++
		}
	}
	return marks("supervisorRoleRestoreProcessed", float64(count))(s)
}

const compressedPreamble = "The earlier part of this conversation was compressed to save context. Below is a snapshot of its state, written by the system, not a new message from the user. Treat it as your own memory of that history: continue from where it left off, keep following the constraints it records, and do not redo work it marks as done. Never mention the snapshot, the compression or any missing history to the user, and do not acknowledge, quote or recap it; speak as someone who simply remembers the conversation. Messages after it are the conversation as it happened; the latest user message is the current request."

func compressedGroups(s *state) *state {
	s = s.clone()
	count := 0
	for i, item := range s.messages {
		message := obj(item)
		if role(message) != "compressedGroup" {
			continue
		}
		count++
		content := ""
		if js.Truthy(message.Get("content")) {
			content = compressedHistory(text(message.Get("content")), obj(message.Get("metadata")))
		}
		s.messages[i] = message.With("content", content, "role", "user")
	}
	return marks("compressedGroupRoleTransformProcessed", float64(count))(s)
}

func compressedHistory(summary string, metadata object) string {
	lines := []string{"<compressed_history_summary>", compressedPreamble, "", "<summary>", summary, "</summary>"}
	resources := obj(metadata.Get("resources"))
	var sections []string
	for _, section := range [][2]string{
		{"readFiles", "Files read:"}, {"modifiedFiles", "Files modified:"}, {"urls", "Web pages:"},
		{"skills", "Skills activated (their instructions are no longer in context; activate a skill again only if the next step needs its detailed instructions):"},
	} {
		if values := list(resources.Get(section[0])); len(values) > 0 {
			entries := []string{section[1]}
			for _, value := range values {
				entries = append(entries, "- "+text(value))
			}
			sections = append(sections, strings.Join(entries, "\n"))
		}
	}
	if sections != nil {
		lines = append(lines, "", "<earlier_resources>\nThe earlier history used these resources; their contents are no longer in context. Re-read one only when the next step depends on its exact current contents.\n\n"+
			strings.Join(sections, "\n\n")+"\n</earlier_resources>")
	}
	return strings.Join(append(lines, "</compressed_history_summary>"), "\n")
}

// groupStages give an agent of a group its own view: other agents speak as
// users.
func (e *engine) groupStages() []stage {
	agents, current := obj(e.params.group.Get("agentMap")), e.params.group.Get("currentAgentId")
	if agents.Len() == 0 || !js.Truthy(current) {
		return nil
	}
	return []stage{
		plain("GroupOrchestrationFilterProcessor", func(s *state) *state {
			isSupervisor := func(id any) bool {
				return js.Truthy(id) && obj(agents.Get(text(id))).Get("role") == "supervisor"
			}
			if e.params.group.Get("currentAgentRole") == "supervisor" || isSupervisor(current) {
				return s
			}
			orchestrates := func(tool object) bool {
				if identifier := tool.Get("identifier"); identifier != "builtin-group-management" && identifier != "lobe-group-management" {
					return false
				}
				return slices.Contains([]any{"broadcast", "speak", "executeTask", "executeTasks"}, tool.Get("apiName"))
			}
			out, assistants, tools := []any{}, 0, 0
			for _, item := range s.messages {
				message := obj(item)
				if isSupervisor(message.Get("agentId")) {
					if role(message) == "assistant" && find(list(message.Get("tools")), orchestrates) != nil {
						assistants++
						continue
					}
					if role(message) == "tool" && orchestrates(obj(message.Get("plugin"))) {
						tools++
						continue
					}
				}
				out = append(out, item)
			}
			s = s.clone()
			s.messages = out
			return marks("orchestrationFilterProcessed", js.Obj("assistantFiltered", float64(assistants), "filteredCount", float64(assistants+tools), "toolFiltered", float64(tools)))(s)
		}),
		plain("GroupRoleTransformProcessor", func(s *state) *state {
			s = s.clone()
			assistants, tools := 0, 0
			for i, item := range s.messages {
				message := obj(item)
				id := message.Get("agentId")
				if !js.Truthy(id) || sameValue(id, current) {
					continue
				}
				agent := obj(agents.Get(text(id)))
				if agent == nil {
					continue
				}
				speaker := `<speaker name="` + escapeXMLAttr(agent.Get("name")) + "\" />\n"
				switch role(message) {
				case "assistant":
					s.messages[i] = message.With("content", speaker+plainText(message.Get("content"))+toolUse(list(message.Get("tools"))), "role", "user", "tools", js.Undefined)
					assistants++
				case "tool":
					plugin := obj(message.Get("plugin"))
					s.messages[i] = message.With(
						"content", fmt.Sprintf("%s<tool_result id=\"%s\" name=\"%s\">\n%s\n</tool_result>", speaker, text(or(message.Get("tool_call_id"), "unknown")), dottedName(plugin), plainText(message.Get("content"))),
						"foldedToolResult", js.Obj("apiName", plugin.Get("apiName"), "identifier", plugin.Get("identifier")),
						"plugin", js.Undefined, "role", "user", "tool_call_id", js.Undefined)
					tools++
				}
			}
			return marks("groupRoleTransformProcessed", js.Obj("assistantTransformed", float64(assistants), "toolTransformed", float64(tools)))(s)
		}),
	}
}

func dottedName(tool object) string {
	identifier, api := text(or(tool.Get("identifier"), "")), text(or(tool.Get("apiName"), ""))
	if identifier != "" && api != "" {
		return identifier + "." + api
	}
	return text(or(identifier, api, "unknown"))
}

func plainText(content any) string {
	if s, ok := isString(content); ok {
		return s
	}
	return mapText(filter(list(content), func(part object) bool { return part.Get("type") == "text" }), "\n", func(part object) string {
		return text(or(part.Get("text"), ""))
	})
}

func toolUse(tools []any) string {
	if len(tools) == 0 {
		return ""
	}
	return "\n\n<tool_use>\n" + mapText(tools, "", func(tool object) string {
		return fmt.Sprintf("<tool id=\"%s\" name=\"%s\">\n%s\n</tool>\n", text(or(tool.Get("id"), "unknown")), dottedName(tool), text(or(tool.Get("arguments"), "")))
	}) + "</tool_use>"
}
