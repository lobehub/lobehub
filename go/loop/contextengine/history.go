package contextengine

import (
	"errors"
	"fmt"
	"slices"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Limiting the history counts a turn with its tool calls, an agent council, a
// comparison and parallel tasks as one item each.

var errCircularHistory = errors.New("Maximum call stack size exceeded")

type historyIndex struct {
	byID     map[string]object
	children map[string][]string
}

func newHistoryIndex(messages []any) *historyIndex {
	x := &historyIndex{map[string]object{}, map[string][]string{}}
	for _, item := range messages {
		x.byID[text(obj(item).Get("id"))] = obj(item)
	}
	for _, item := range messages {
		if parent := obj(item).Get("parentId"); js.Truthy(parent) {
			x.children[text(parent)] = append(x.children[text(parent)], text(obj(item).Get("id")))
		}
	}
	return x
}

func (x *historyIndex) tasksUnder(parent any) []string {
	var tasks []string
	for _, id := range x.children[text(parent)] {
		if role(x.byID[id]) == "task" {
			tasks = append(tasks, id)
		}
	}
	return tasks
}

func isCouncilTool(m object) bool {
	return role(m) == "tool" && obj(m.Get("metadata")).Get("agentCouncil") == true
}

// turn collects an assistant message, its tool results and the assistant
// messages that follow them.
func (x *historyIndex) turn(id string, group *set, open map[string]bool) error {
	assistant := x.byID[id]
	if role(assistant) != "assistant" {
		return nil
	}
	if open[id] {
		return errCircularHistory
	}
	open[id] = true
	defer delete(open, id)
	group.add(id)
	for _, item := range list(assistant.Get("tools")) {
		toolID := text(obj(item).Get("id"))
		tool := x.byID[toolID]
		if tool == nil {
			continue
		}
		group.add(toolID)
		if obj(tool.Get("metadata")).Get("agentCouncil") == true || len(x.tasksUnder(toolID)) > 1 || len(x.children[toolID]) == 0 {
			continue
		}
		next := x.children[toolID][0]
		if following := x.byID[next]; role(following) == "assistant" && sameValue(following.Get("agentId"), assistant.Get("agentId")) {
			if err := x.turn(next, group, open); err != nil {
				return err
			}
		}
	}
	return nil
}

func (x *historyIndex) groupOf(m object) (*set, error) {
	id := text(m.Get("id"))
	group := newSet()
	// With the same id twice, the later message stands for both.
	switch start := x.byID[id]; {
	case !x.startsGroup(m):
		group.add(id)
	case role(start) == "assistant" && len(list(start.Get("tools"))) > 0:
		return group, x.turn(id, group, map[string]bool{})
	case isCouncilTool(start):
		group.add(id)
		for _, child := range x.children[id] {
			group.add(child)
			for _, tool := range list(x.byID[child].Get("tools")) {
				group.add(text(obj(tool).Get("id")))
			}
		}
	case obj(start.Get("metadata")).Get("compare") == true:
		group.add(id)
		group.add(x.children[id]...)
	case role(start) == "task" && js.Truthy(start.Get("parentId")) && len(x.tasksUnder(start.Get("parentId"))) > 1:
		group.add(text(start.Get("parentId")))
		group.add(x.tasksUnder(start.Get("parentId"))...)
	default:
		group.add(id)
	}
	return group, nil
}

func (x *historyIndex) startsGroup(m object) bool {
	if role(m) == "assistant" && len(list(m.Get("tools"))) > 0 || isCouncilTool(m) || obj(m.Get("metadata")).Get("compare") == true {
		return true
	}
	if role(m) == "task" && js.Truthy(m.Get("parentId")) {
		tasks := x.tasksUnder(m.Get("parentId"))
		return len(tasks) > 1 && tasks[0] == text(m.Get("id"))
	}
	return false
}

// SliceMessages is getSlicedMessages: the last count items of the history.
func SliceMessages(messages []any, enabled bool, count any) ([]any, error) {
	if !enabled || js.IsUndefined(count) {
		return messages, nil
	}
	limit, _ := number(count)
	if limit <= 0 {
		return []any{}, nil
	}
	x := newHistoryIndex(messages)
	groupOf, processed := map[string]*set{}, map[string]bool{}
	for _, item := range messages {
		id := text(obj(item).Get("id"))
		if processed[id] {
			continue
		}
		group, err := x.groupOf(obj(item))
		if err != nil {
			return nil, err
		}
		for _, member := range group.order {
			groupOf[member], processed[member] = group, true
		}
	}
	chosen, selected := map[*set]bool{}, map[string]bool{}
	for i := len(messages) - 1; i >= 0 && float64(len(chosen)) < limit; i-- {
		if group := groupOf[text(obj(messages[i]).Get("id"))]; group != nil {
			chosen[group] = true
			for _, id := range group.order {
				selected[id] = true
			}
		}
	}
	return slices.DeleteFunc(slices.Clone(messages), func(m any) bool { return !selected[text(obj(m).Get("id"))] }), nil
}

func (e *engine) truncateHistory(s *state) (*state, error) {
	messages, err := SliceMessages(s.messages, js.Truthy(e.params.enableHistoryCount), e.params.historyCount)
	if err != nil {
		return nil, fmt.Errorf("[HistoryTruncateProcessor] Processing failed: %w", err)
	}
	before := len(s.messages)
	s = s.clone()
	s.messages = messages
	return marks("historyTruncated", float64(before-len(messages)), "finalMessageCount", float64(len(messages)))(s), nil
}
