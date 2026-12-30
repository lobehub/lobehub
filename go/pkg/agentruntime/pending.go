package agentruntime

import (
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// currentStep returns the last step with tool calls that a group has folded, or
// nil when there is none.
func currentStep(message any) any {
	role := get(message, "role")
	if role != "assistantGroup" && role != "supervisor" {
		return nil
	}
	for _, child := range slices.Backward(array(get(message, "children"))) {
		if len(array(get(child, "tools"))) > 0 {
			return child
		}
	}
	return nil
}

func isPending(row any) bool {
	return get(row, "role") == "tool" && get(row, "pluginIntervention", "status") == "pending"
}

// pendingInStep rebuilds the tool rows of a step that a group has folded.
func pendingInStep(group, child any) []any {
	var rows []any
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
	return rows
}

// CallOf returns the call that a tool row answers. The row keeps the ID of the
// call beside the call, and the state of its approval inside.
func CallOf(row any) any {
	plugin := get(row, "plugin")
	if !js.Truthy(plugin) {
		return js.Undefined
	}
	id := coalesce(get(row, "tool_call_id"), get(plugin, "id"))
	if !js.Truthy(id) {
		return js.Undefined
	}
	return js.AsObject(plugin).Without("intervention").Set("id", id)
}

// PendingRows returns the tool rows that wait for an approval and belong to the
// last assistant message with tool calls. Older ones no longer count.
func PendingRows(messages []any) []any {
	for i := len(messages) - 1; i >= 0; i-- {
		message := messages[i]
		if step := currentStep(message); step != nil {
			return pendingInStep(message, step)
		}
		if get(message, "role") != "assistant" || len(array(get(message, "tool_calls"))) == 0 && len(array(get(message, "tools"))) == 0 {
			continue
		}
		var rows []any
		for _, row := range messages {
			if isPending(row) && same(get(row, "parentId"), get(message, "id")) {
				rows = append(rows, js.AsObject(row).With("plugin", CallOf(row)))
			}
		}
		return rows
	}
	return nil
}
