package agentruntime

import (
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	skillsTool    = "builtin-skills"
	activatorTool = "lobe-activator"
)

// invocation is a tool call seen in the history. The state is what its result
// kept for the program.
type invocation struct{ api, identifier, state, callID any }

// invocations lists the tool calls of a message: of a tool row, of the rows a
// group has folded, and of the messages a summary stands for.
func invocations(message any) []invocation {
	if get(message, "role") == "tool" {
		return []invocation{{get(message, "plugin", "apiName"), get(message, "plugin", "identifier"), get(message, "pluginState"), get(message, "tool_call_id")}}
	}
	var found []invocation
	for _, child := range array(get(message, "children")) {
		for _, tool := range array(get(child, "tools")) {
			found = append(found, invocation{get(tool, "apiName"), get(tool, "identifier"), get(tool, "result", "state"), get(tool, "id")})
		}
	}
	for _, compressed := range array(get(message, "compressedMessages")) {
		found = append(found, invocations(compressed)...)
	}
	return found
}

func isSkillTool(identifier string) bool {
	return identifier == skillsTool || identifier == "lobe-skills" || identifier == activatorTool
}

// IsTodoChange reports a call that rewrites the todo list.
func IsTodoChange(identifier, api any) bool {
	return identifier == "lobe-agent" && (api == "clearTodos" || api == "createTodos" || api == "updateTodos")
}

// NormalizeTodos reads a stored todo list as `items` and `updatedAt`, or
// returns nil when an item is not one. Now is used when it has no time.
func NormalizeTodos(value any, now string) *js.Object {
	items, ok := js.AsArray(value)
	if !ok {
		if items, ok = js.AsArray(get(value, "items")); !ok {
			return nil
		}
	}
	for _, item := range items {
		status := get(item, "status")
		if _, isText := get(item, "text").(string); !isText || status != "todo" && status != "processing" && status != "completed" {
			return nil
		}
	}
	if updated := js.AsString(get(value, "updatedAt")); updated != "" {
		now = updated
	}
	return js.Obj("items", items, "updatedAt", now)
}

// LatestTodos is the newest todo list a tool left in the history, or nil.
func LatestTodos(messages []any, now string) *js.Object {
	for _, message := range slices.Backward(messages) {
		for _, call := range slices.Backward(invocations(message)) {
			if todos := NormalizeTodos(get(call.state, "todos"), now); todos != nil {
				return todos
			}
		}
	}
	return nil
}

// TodoStreaks counts, for each todo change of a batch, the changes in a row
// before it: those that end the history and those earlier in the batch.
func TodoStreaks(calls, messages []any) map[string]int {
	pending := map[any]bool{}
	for _, call := range calls {
		pending[get(call, "id")] = true
	}
	streak := trailingTodoChanges(messages, pending)
	streaks := map[string]int{}
	for _, call := range calls {
		if !IsTodoChange(get(call, "identifier"), get(call, "apiName")) {
			streak = 0
			continue
		}
		streaks[js.String(get(call, "id"))] = streak
		streak++
	}
	return streaks
}

func trailingTodoChanges(messages []any, pending map[any]bool) int {
	count := 0
	for _, message := range slices.Backward(messages) {
		if get(message, "role") == "user" {
			break
		}
		for _, call := range slices.Backward(invocations(message)) {
			if js.Truthy(call.callID) && pending[call.callID] {
				continue
			}
			if !IsTodoChange(call.identifier, call.api) {
				return count
			}
			count++
		}
	}
	return count
}

// ActivatedSkills lists the skills the conversation has activated, the last
// used one at the end. Each has `description`, `id` if it has one, and `name`.
func ActivatedSkills(messages []any) []any {
	var keys, skills []any
	activate := func(skill any) {
		name, id := get(skill, "name"), get(skill, "id")
		if !js.Truthy(name) {
			return
		}
		key := coalesce(id, name)
		if at := slices.Index(keys, key); at >= 0 {
			keys, skills = slices.Delete(keys, at, at+1), slices.Delete(skills, at, at+1)
		}
		entry := js.Obj("description", get(skill, "description"))
		if js.Truthy(id) {
			entry.Set("id", id)
		}
		keys, skills = append(keys, key), append(skills, entry.Set("name", name))
	}
	for _, message := range messages {
		for _, call := range invocations(message) {
			if !isSkillTool(js.AsString(call.identifier)) {
				continue
			}
			switch call.api {
			case "activateSkill":
				activate(call.state)
			case "activateTools":
				for _, skill := range array(get(call.state, "activatedSkills")) {
					activate(skill)
				}
			}
		}
	}
	return skills
}
