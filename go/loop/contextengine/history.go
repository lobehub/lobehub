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

// unstoredPrompt is the message that drives a run and was never stored, or nil.
func unstoredPrompt(messages []any) object {
	for _, item := range messages {
		if m := obj(item); role(m) == "user" && !js.Truthy(m.Get("id")) {
			return m
		}
	}
	return nil
}

// openTurn is an answer whose latest step called tools. The results and the
// next step belong to it.
type openTurn struct {
	agent any
	calls map[any]bool
	group *set
}

// runGroups groups the list of a run whose prompt was never stored. Other runs
// read their answers back as one message each. This one has every step by
// itself, so an answer is put together here: a step that calls tools, the
// results, and the steps that follow, up to the first one without calls or the
// next other message.
func (x *historyIndex) runGroups(messages []any) (groups []*set, err error) {
	groupOf := map[string]*set{}
	add := func(group *set, id string) {
		group.add(id)
		groupOf[id] = group
	}
	var turn *openTurn
	for _, item := range messages {
		m, id := obj(item), text(obj(item).Get("id"))
		metadata := obj(m.Get("metadata"))
		if groupOf[id] != nil {
			turn = nil
			continue
		}
		if role(m) == "assistant" && !js.Truthy(metadata.Get("compare")) {
			// The answers of the run itself name no agent.
			agent := m.Get("agentId")
			if turn != nil && js.Truthy(turn.agent) && js.Truthy(agent) && turn.agent != agent {
				turn = nil
			}
			next := &openTurn{agent: agent, calls: map[any]bool{}}
			if turn == nil {
				next.group = newSet()
				groups = append(groups, next.group)
			} else {
				next.group, next.calls, next.agent = turn.group, turn.calls, js.Coalesce(turn.agent, agent)
			}
			add(next.group, id)
			calls := list(m.Get("tools"))
			if len(calls) == 0 {
				calls = list(m.Get("tool_calls"))
			}
			for _, call := range calls {
				next.calls[obj(call).Get("id")] = true
			}
			if turn = next; len(calls) == 0 {
				turn = nil
			}
			continue
		}
		if role(m) == "tool" && !js.Truthy(metadata.Get("agentCouncil")) {
			if call := m.Get("tool_call_id"); turn != nil && js.Truthy(call) && turn.calls[call] {
				add(turn.group, id)
				continue
			}
			// Rows that a tool of a group writes under its own result.
			if parent := m.Get("parentId"); js.Truthy(parent) && role(x.byID[text(parent)]) == "tool" && groupOf[text(parent)] != nil {
				add(groupOf[text(parent)], id)
				continue
			}
		}
		found, err := x.groupOf(m)
		if err != nil {
			return nil, err
		}
		group := newSet()
		groups = append(groups, group)
		for _, member := range found.order {
			add(group, member)
		}
		turn = nil
	}
	return groups, nil
}

// storedGroups groups a list as it is read back from the database.
func (x *historyIndex) storedGroups(messages []any) (groups []*set, err error) {
	processed := map[string]bool{}
	for _, item := range messages {
		if processed[text(obj(item).Get("id"))] {
			continue
		}
		group, err := x.groupOf(obj(item))
		if err != nil {
			return nil, err
		}
		groups = append(groups, group)
		for _, member := range group.order {
			processed[member] = true
		}
	}
	return groups, nil
}

// SliceMessages is getSlicedMessages: the last count items of the history. A
// prompt that was never stored cannot be read back, so it always stays. It
// counts like any message of the user when the limit reaches it.
func SliceMessages(messages []any, enabled bool, count any) ([]any, error) {
	if !enabled || js.IsUndefined(count) {
		return messages, nil
	}
	limit, _ := number(count)
	if limit <= 0 {
		return []any{}, nil
	}
	x, prompt := newHistoryIndex(messages), unstoredPrompt(messages)
	group := x.storedGroups
	if prompt != nil {
		group = x.runGroups
	}
	groups, err := group(messages)
	if err != nil {
		return nil, err
	}
	groupOf := map[string]*set{}
	for _, group := range groups {
		for _, member := range group.order {
			groupOf[member] = group
		}
	}
	chosen := map[*set]bool{}
	for i := len(messages) - 1; i >= 0 && float64(len(chosen)) < limit; i-- {
		if group := groupOf[text(obj(messages[i]).Get("id"))]; group != nil {
			chosen[group] = true
		}
	}
	if prompt != nil {
		chosen[groupOf[text(prompt.Get("id"))]] = true
	}
	selected := map[string]bool{}
	for group := range chosen {
		for _, id := range group.order {
			selected[id] = true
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
