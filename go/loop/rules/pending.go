package rules

import (
	"github.com/lobehub/lobehub/go/agent/js"
)

func isFolded(message any) bool {
	role := get(message, "role")
	if role != "assistantGroup" && role != "supervisor" {
		return false
	}
	for _, child := range array(get(message, "children")) {
		if len(array(get(child, "tools"))) > 0 {
			return true
		}
	}
	return false
}

func isPending(row any) bool {
	return get(row, "role") == "tool" && get(row, "pluginIntervention", "status") == "pending"
}

// pendingInGroup rebuilds the tool rows that a group has folded.
func pendingInGroup(group any) []any {
	var rows []any
	for _, child := range array(get(group, "children")) {
		for _, tool := range array(get(child, "tools")) {
			if get(tool, "intervention", "status") != "pending" {
				continue
			}
			rows = append(rows, js.Obj(
				"id", get(tool, "result_msg_id"),
				"parentId", get(group, "id"),
				"plugin", js.AsObject(tool).Without("intervention", "result", "result_msg_id"),
				"pluginIntervention", get(tool, "intervention"),
				"role", "tool",
				"tool_call_id", get(tool, "id"),
			))
		}
	}
	return rows
}

// PendingRows returns the tool rows that wait for an approval and belong to the
// last assistant message with tool calls. Older ones no longer count.
func PendingRows(messages []any) []any {
	for i := len(messages) - 1; i >= 0; i-- {
		message := messages[i]
		if isFolded(message) {
			return pendingInGroup(message)
		}
		if get(message, "role") != "assistant" || len(array(get(message, "tool_calls"))) == 0 && len(array(get(message, "tools"))) == 0 {
			continue
		}
		var rows []any
		for _, row := range messages {
			if isPending(row) && same(get(row, "parentId"), get(message, "id")) {
				rows = append(rows, row)
			}
		}
		return rows
	}
	return nil
}
