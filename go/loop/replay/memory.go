package replay

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/loop/store"
)

// memory stands in for the database, with the rules of the statements in
// loop/store/queries. The engine never reads its rows back. One goroutine
// writes at a time.
type memory struct {
	last   *End
	rows   []object
	groups []object
	// earlier are the messages of the summaries the turn began with.
	earlier map[string][]any
}

// summed remembers the summaries among the messages the turn began with.
func (m *memory) summed(messages any) {
	m.earlier = map[string][]any{}
	items, _ := js.AsArray(messages)
	for _, item := range items {
		group := obj(item)
		if group.Get("role") != "compressedGroup" {
			continue
		}
		omitted, _ := js.AsArray(group.Get("compressedOmittedIds"))
		members := slices.Clone(omitted)
		add := func(id any) {
			if js.AsString(id) != "" && !slices.Contains(members, id) {
				members = append(members, id)
			}
		}
		var walk func(any)
		walk = func(value any) {
			nodes, _ := js.AsArray(value)
			for _, node := range nodes {
				add(obj(node).Get("id"))
				tools, _ := js.AsArray(obj(node).Get("tools"))
				for _, tool := range tools {
					add(obj(tool).Get("result_msg_id"))
				}
				walk(obj(node).Get("children"))
			}
		}
		walk(group.Get("compressedMessages"))
		m.earlier[js.AsString(group.Get("id"))] = members
	}
}

func (m *memory) end() *End { return m.last }

func find(rows []object, id string) object {
	for _, row := range rows {
		if row.Get("id") == id {
			return row
		}
	}
	return nil
}

// row is the message with this id. One that an earlier turn wrote is known
// here only by what this turn changes.
func (m *memory) row(id string) object {
	row := find(m.rows, id)
	if row == nil {
		row = js.Obj("id", id)
		m.rows = append(m.rows, row)
	}
	return row
}

// text is the content of a message this turn wrote.
func (m *memory) text(id string) (string, bool) {
	row := find(m.rows, id)
	if row == nil || !row.Has("content") {
		return "", false
	}
	return js.AsString(row.Get("content")), true
}

func (m *memory) insert(row object) {
	if find(m.rows, js.AsString(row.Get("id"))) == nil {
		m.rows = append(m.rows, row)
	}
}

// put sets the columns that hold something. A missing one is left out of a row.
func put(row object, name string, raw json.RawMessage) {
	if value, _ := js.Parse(string(raw)); len(raw) > 0 && !js.Nullish(value) {
		row.Set(name, store.Kept(value))
	}
}

func name(row object, column, value string) {
	if value != "" {
		row.Set(column, value)
	}
}

// merge adds the fields of a JSON column to those it has.
func merge(row object, name string, raw json.RawMessage) {
	value, _ := js.Parse(string(raw))
	if added := obj(value); added != nil {
		row.Set(name, store.Kept(js.Obj().Assign(obj(row.Get(name))).Assign(added)))
	}
}

func attach(row object, files []string) {
	if len(files) == 0 {
		return
	}
	have, _ := js.AsArray(row.Get("files"))
	for _, id := range files {
		if !slices.Contains(have, any(id)) {
			have = append(slices.Clip(have), id)
		}
	}
	row.Set("files", have)
}

func (m *memory) open(a store.NewAnswer) {
	row := js.Obj("id", a.ID, "role", "assistant", "content", "", "metadata", js.Obj())
	name(row, "parentId", a.ParentID)
	name(row, "model", a.Model)
	name(row, "provider", a.Provider)
	merge(row, "metadata", a.Metadata)
	m.insert(row)
}

func (m *memory) save(a store.Answer) {
	row := m.row(a.ID)
	if a.Content != nil {
		row.Set("content", *a.Content)
	}
	put(row, "tools", a.Tools)
	put(row, "reasoning", a.Reasoning)
	put(row, "search", a.Search)
	put(row, "usage", a.Usage)
	row.Delete("error")
	put(row, "error", a.Error)
	merge(row, "metadata", a.Metadata)
	name(row, "model", a.Model)
	name(row, "provider", a.Provider)
	attach(row, a.Files)
}

func (m *memory) opened(parent string, tools []store.NewTool) {
	for _, tool := range tools {
		kind := tool.Type
		if kind == "" {
			kind = "default"
		}
		plugin := js.Obj("toolCallId", tool.CallID, "identifier", tool.Identifier, "apiName", tool.APIName, "arguments", tool.Arguments, "type", kind)
		put(plugin, "state", tool.State)
		put(plugin, "error", tool.Error)
		put(plugin, "intervention", tool.Intervention)
		row := js.Obj("id", tool.ID, "role", "tool", "content", tool.Content, "metadata", js.Obj(), "plugin", plugin)
		name(row, "parentId", parent)
		name(row, "agentId", tool.AgentID)
		merge(row, "metadata", tool.Metadata)
		m.insert(row)
	}
}

func (m *memory) plugin(id string) object {
	row := m.row(id)
	if obj(row.Get("plugin")) == nil {
		row.Set("plugin", js.Obj())
	}
	return obj(row.Get("plugin"))
}

func (m *memory) settle(r store.ToolOutcome) {
	row, plugin := m.row(r.ID), m.plugin(r.ID)
	row.Set("content", r.Content)
	merge(row, "metadata", r.Metadata)
	if r.ReplaceState {
		plugin.Delete("state")
	}
	merge(plugin, "state", r.State)
	put(plugin, "error", r.Error)
	merge(plugin, "intervention", r.Intervention)
	attach(row, r.Files)
}

func (m *memory) Claim(_ context.Context, id string, epoch int64) (store.Turn, error) {
	m.last = nil
	return store.Turn{ID: id, Epoch: epoch}, nil
}

func (m *memory) OpenAnswer(_ context.Context, _ store.Turn, a store.NewAnswer) error {
	m.open(a)
	return nil
}

func (m *memory) SaveAnswer(_ context.Context, _ store.Turn, a store.Answer, _ *store.Progress, refused []store.NewTool) error {
	m.save(a)
	m.opened(a.ID, refused)
	return nil
}

func (m *memory) DropAnswer(_ context.Context, _ store.Turn, id string) error {
	m.rows = slices.DeleteFunc(m.rows, func(row object) bool {
		content := row.Get("content")
		return row.Get("id") == id && (content == "" || content == store.FirstAnswer) && !row.Has("tools")
	})
	return nil
}

func (m *memory) OpenTools(_ context.Context, _ store.Turn, parent string, tools []store.NewTool) error {
	m.opened(parent, tools)
	return nil
}

func (m *memory) FinishTool(_ context.Context, _ store.Turn, r store.ToolOutcome, _ store.Progress, next *store.NewAnswer) error {
	m.settle(r)
	if next != nil {
		m.open(*next)
	}
	return nil
}

func (m *memory) AddUserMessages(_ context.Context, _ store.Turn, messages []store.UserMessage) error {
	for _, message := range messages {
		row := js.Obj("id", message.ID, "role", "user", "content", message.Content, "metadata", js.Obj())
		name(row, "parentId", message.ParentID)
		merge(row, "metadata", message.Metadata)
		if len(message.Editor) > 0 {
			merge(row, "editorData", message.Editor)
		}
		attach(row, message.Files)
		m.insert(row)
	}
	return nil
}

func (m *memory) Decide(_ context.Context, _ store.Turn, d store.Decision) error {
	plugin := m.plugin(d.MessageID)
	merge(plugin, "intervention", d.Intervention)
	if d.Arguments != nil {
		plugin.Set("arguments", *d.Arguments)
		if d.AnswerID != "" {
			answer := m.row(d.AnswerID)
			tools, _ := js.AsArray(answer.Get("tools"))
			tools = slices.Clone(tools)
			for i, tool := range tools {
				if obj(tool).Get("id") == d.CallID {
					tools[i] = obj(tool).With("arguments", *d.Arguments)
				}
			}
			if tools != nil {
				answer.Set("tools", tools)
			}
		}
	}
	if d.Card != nil {
		m.settle(*d.Card)
	}
	return nil
}

// Summaries finds none: a recording has only its own turn.
func (m *memory) Summaries(context.Context, store.Turn, []string) ([]store.Summary, error) {
	return nil, nil
}

func (m *memory) OpenGroup(_ context.Context, _ store.Turn, g store.Group) error {
	members := make([]any, len(g.MessageIDs))
	for i, id := range g.MessageIDs {
		members[i] = id
	}
	group := js.Obj("id", g.ID, "content", "...", "messageIds", members)
	put(group, "metadata", g.Metadata)
	m.groups = append(m.groups, group)
	return nil
}

func (m *memory) FinishGroup(_ context.Context, _ store.Turn, id, summary string, sources []string) error {
	group := find(m.groups, id)
	if group == nil {
		return nil
	}
	group.Set("content", summary)
	members, _ := js.AsArray(group.Get("messageIds"))
	for _, source := range sources {
		members = slices.Concat(m.earlier[source], members)
		if taken := find(m.groups, source); taken != nil {
			own, _ := js.AsArray(taken.Get("messageIds"))
			members = slices.Concat(own, members)
		}
	}
	group.Set("messageIds", members)
	m.groups = slices.DeleteFunc(m.groups, func(g object) bool { return slices.Contains(sources, js.AsString(g.Get("id"))) })
	return nil
}

func (m *memory) DropGroup(_ context.Context, _ store.Turn, id string) error {
	m.groups = slices.DeleteFunc(m.groups, func(g object) bool { return g.Get("id") == id })
	return nil
}

func (m *memory) Park(_ context.Context, _ store.Turn, status string, _ time.Time, _ store.Totals) error {
	m.last = &End{Status: status}
	return nil
}

func (m *memory) Finish(_ context.Context, _ store.Turn, end store.End) (int64, error) {
	if end.Answer != nil {
		m.save(*end.Answer)
		m.opened(end.Answer.ID, end.Refused)
	}
	for _, closed := range end.Closed {
		m.settle(closed)
	}
	m.last = &End{Status: end.Status, Reason: end.CompletionReason, Finish: end.FinishReason, Error: json.RawMessage(end.Error)}
	return 0, nil
}

func (m *memory) Heartbeat(context.Context, store.Turn) error             { return nil }
func (m *memory) Remains(context.Context, string) (*store.Remains, error) { return nil, nil }

// table is the rows as a reader of the database would find them.
func table(rows []object) []json.RawMessage {
	out := make([]json.RawMessage, len(rows))
	for i, row := range rows {
		out[i] = js.Stringify(store.KeptRow(row))
	}
	return out
}
