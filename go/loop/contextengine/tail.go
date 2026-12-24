package contextengine

import (
	"fmt"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// tailStages add what belongs behind the conversation.
func (e *engine) tailStages() []stage {
	return []stage{
		plain("GoalContextSyntheticInjector", e.goalOverview),
		plain("TodoInjector", e.todoList),
		plain("RuntimeAdditionalContextProvider", e.additionalContexts),
	}
}

func syntheticCall(id, name string) object {
	return js.Obj("function", js.Obj("arguments", "{}", "name", name), "id", id, "type", "function")
}

func (e *engine) goalOverview(s *state) *state {
	overview := obj(e.params.initialContext.Get("goalOverview"))
	at := lastIndexOfRole(s.messages, "user")
	if overview == nil || at < 0 {
		return s
	}
	s = s.clone()
	const id = "synthetic-getGoalContext"
	s.messages = slices.Insert(s.messages, at+1,
		any(js.Obj("content", "", "id", "synthetic-assistant-goal", "role", "assistant", "tool_calls", []any{syntheticCall(id, "getGoalContext")})),
		any(js.Obj("content", formatGoal(overview), "id", "synthetic-tool-goal", "role", "tool", "tool_call_id", id)))
	return s
}

func formatGoal(overview object) string {
	goal := obj(overview.Get("goal"))
	lines := []string{
		"<goal_overview>",
		"<hint>The user is currently viewing this Goal's progress page and their questions are about it. Answer from this snapshot of the on-screen state — do not claim you cannot see the goal, and do not re-fetch it.</hint>",
		fmt.Sprintf("Goal: %s [%s]", text(goal.Get("title")), text(goal.Get("status"))),
	}
	if requirement := trimmed(goal.Get("requirement")); requirement != "" {
		lines = append(lines, "Requirement: "+requirement)
	}
	if tasks := list(overview.Get("tasks")); len(tasks) > 0 {
		lines = append(lines, "", fmt.Sprintf("Tasks (%d):", len(tasks)))
		for _, item := range tasks {
			task := obj(item)
			line := "  "
			if js.Truthy(task.Get("seq")) {
				line += "#" + text(task.Get("seq")) + " "
			}
			line += fmt.Sprintf("[%s] %s", text(task.Get("status")), text(task.Get("title")))
			if attempts, ok := number(task.Get("attempts")); ok && attempts > 1 {
				line += fmt.Sprintf("  (attempt %s)", text(attempts))
			}
			lines = append(lines, line)
		}
	}
	if findings := list(overview.Get("findings")); len(findings) > 0 {
		lines = append(lines, "", fmt.Sprintf("Findings (%d):", len(findings)))
		for _, finding := range findings {
			lines = append(lines, "  - "+text(finding))
		}
	}
	if decisions := list(overview.Get("pendingDecisions")); len(decisions) > 0 {
		lines = append(lines, "", fmt.Sprintf("Pending decisions waiting on the user (%d):", len(decisions)))
		for _, decision := range decisions {
			lines = append(lines, "  - "+text(obj(decision).Get("question")))
		}
	}
	return strings.Join(append(lines, "</goal_overview>"), "\n")
}

func (e *engine) todoList(s *state) *state {
	plan := e.params.planTodo
	items := list(obj(plan.Get("todos")).Get("items"))
	if !js.Truthy(plan.Get("enabled")) || plan.Get("injectTodos") == false || len(items) == 0 ||
		find(s.messages, func(m object) bool {
			meta := obj(m.Get("meta"))
			return role(m) == "user" && meta.Get("virtualLastUser") != true && meta.Get("systemInjection") != true
		}) == nil {
		return s
	}
	lines := []string{"<todos>"}
	count := map[any]int{}
	for i, item := range items {
		todo := obj(item)
		status := js.AsString(todo.Get("status"))
		count[status]++
		lines = append(lines, fmt.Sprintf(`<todo index="%d" status="%s">%s</todo>`, i, text(todo.Get("status")), text(todo.Get("text"))))
	}
	lines = append(lines, fmt.Sprintf(`<progress completed="%d" processing="%d" total="%d" />`, count["completed"], count["processing"], len(items)), "</todos>")
	s = s.clone()
	s.messages = append(s.messages, e.injected(wrapContext(strings.Join(lines, "\n"), "todo_context"), "virtual-last-user-TodoInjector-", "user",
		"injectType", "TodoInjector", "virtualLastUser", true))
	return marks("todoInjected", true, "todoCount", float64(len(items)), "todoCompletedCount", float64(count["completed"]),
		"todoProcessingCount", float64(count["processing"]))(s)
}

func renderAdditional(fragment object) string {
	wrapper, content := obj(fragment.Get("wrapper")), obj(fragment.Get("content"))
	tag, attributes := text(wrapper.Get("tag")), ""
	for key, value := range obj(wrapper.Get("attributes")).All() {
		attributes += " " + key + `="` + escapeXMLAttr(value) + `"`
	}
	var body string
	if content.Get("type") == "text" {
		body = escapeXMLContent(content.Get("text"))
	} else {
		body = mapText(list(content.Get("sections")), "\n", func(section object) string {
			value, name := section.Get("value"), text(section.Get("tag"))
			if section.Get("format") == "text" {
				return "<" + name + ">" + escapeXMLContent(text(value)) + "</" + name + ">"
			}
			var json string
			if section.Get("format") == "compact_json" {
				json = string(js.Stringify(value))
			} else {
				json = js.Indented(value)
			}
			return "<" + name + ">\n" + strings.NewReplacer("<", `\u003c`, ">", `\u003e`).Replace(json) + "\n</" + name + ">"
		})
	}
	return "<" + tag + attributes + ">\n" + body + "\n</" + tag + ">"
}

func contextToolName(fragment object) string {
	name := js.ToUnits(text(obj(fragment.Get("wrapper")).Get("tag")))
	name = name[:min(len(name), 64)]
	for i, c := range name {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			name[i] = '_'
		}
	}
	if len(name) == 0 {
		return "context"
	}
	return js.FromUnits(name)
}

func (e *engine) additionalContexts(s *state) *state {
	var head, tail []string
	var asTools []any
	for _, item := range e.params.additionalContexts {
		fragment := obj(item)
		switch placement := fragment.Get("placement"); {
		case placement == "virtual_tail" && fragment.Get("presentation") == "tool_result":
			asTools = append(asTools, item)
		case placement == "virtual_tail":
			tail = append(tail, renderAdditional(fragment))
		case placement == "stable_prefix":
			head = append(head, renderAdditional(fragment))
		}
	}
	if head == nil && tail == nil && asTools == nil {
		return s
	}
	s = s.clone()
	if head != nil {
		e.addStableContext(s, strings.Join(head, "\n\n"))
	}
	const name = "RuntimeAdditionalContextProvider"
	if tail != nil {
		content := strings.Join(tail, "\n\n")
		last := len(s.messages) - 1
		if message := lastMessage(s.messages); role(message) == "user" && obj(message.Get("meta")).Get("virtualLastUser") == true {
			s.messages[last] = e.appendText(message, content)
		} else {
			s.messages = append(s.messages, e.injected(content, "virtual-last-user-"+name+"-", "user", "injectType", name, "virtualLastUser", true))
		}
	}
	if asTools != nil {
		calls, results := make([]any, len(asTools)), make([]any, len(asTools))
		for i, item := range asTools {
			tool := contextToolName(obj(item))
			id := fmt.Sprintf("call_ctx_%d_%s", i, tool)
			calls[i] = syntheticCall(id, tool)
			results[i] = js.Obj("content", renderAdditional(obj(item)), "createdAt", e.now, "id", "synthetic-tool-"+name+"-"+id+"-"+text(e.now),
				"meta", js.Obj("injectType", name), "role", "tool", "tool_call_id", id, "updatedAt", e.now)
		}
		s.messages = append(s.messages, js.Obj("content", "", "createdAt", e.now, "id", "synthetic-assistant-"+name+"-"+text(e.now),
			"meta", js.Obj("injectType", name), "role", "assistant", "tool_calls", calls, "updatedAt", e.now))
		s.messages = append(s.messages, results...)
	}
	return s
}

func lastMessage(messages []any) object {
	if len(messages) == 0 {
		return nil
	}
	return obj(messages[len(messages)-1])
}

// addStableContext puts context in front of the injected first user message.
func (e *engine) addStableContext(s *state, content string) {
	for i, item := range s.messages {
		message := obj(item)
		if obj(message.Get("meta")).Get("systemInjection") != true {
			continue
		}
		s.messages[i] = message.With("content", content+"\n\n"+text(message.Get("content")), "updatedAt", e.now)
		return
	}
	for i, item := range s.messages {
		if message := obj(item); role(message) == "user" && obj(message.Get("meta")).Get("virtualLastUser") != true {
			s.messages = slices.Insert(s.messages, i, any(e.injected(content, "system-injection-", "user", "systemInjection", true)))
			return
		}
	}
}
