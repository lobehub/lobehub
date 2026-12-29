package conversationflow

import (
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Compress returns the conversation once a summary stands for some rows and
// for older summaries, whose rows it takes over. The group holds the ID, the
// text and the metadata of the summary, and the time it was made.
func (t *Transcript) Compress(group *js.Object, rows, sources []any) []any {
	var (
		taken   = t.members(rows, sources, group.Get("updatedAt"))
		out     []any
		last    any
		place   = 0
		created any
		// split is set once rows that stay come after some that went.
		split bool
	)
	for _, message := range t.Messages() {
		if obj(message).Get("role") == "compressedGroup" {
			if slices.Contains(sources, id(message)) {
				place, created, last = len(out), obj(message).Get("createdAt"), obj(message).Get("lastMessageId")
			} else {
				out = append(out, message)
			}
			continue
		}
		own := (&Transcript{Base: []any{message}}).Flat()
		goes := func(row any) bool { return slices.Contains(rows, id(row)) }
		if !slices.ContainsFunc(own, goes) {
			if slices.Contains(rows, obj(message).Get("parentId")) && len(list(obj(own[0]).Get("tools"))) == 0 {
				// Steps before the first call stand alone without their question.
				out = (&Transcript{Base: out, Rows: own}).Messages()
			} else {
				out = append(out, message)
			}
			continue
		}
		for _, row := range own {
			if goes(row) {
				created, last = obj(row).Get("createdAt"), id(row)
			}
		}
		// What is left of an answer follows the rows that went, also those that
		// somebody else wrote during the answer.
		if !split {
			place = len(out)
		}
		left := slices.DeleteFunc(own, goes)
		split = split || len(left) > 0
		out = (&Transcript{Base: out, Rows: left}).Messages()
	}
	node := js.Obj(
		"compressedMessages", taken.states, "compressedOmittedIds", taken.ids, "compressedTurnCount", taken.turns(),
		"content", group.Get("content"), "createdAt", created, "id", group.Get("id"), "lastMessageId", last,
		"metadata", group.Get("metadata"), "pinnedMessages", []any{}, "role", "compressedGroup",
		"threadId", group.Get("threadId"), "topicId", group.Get("topicId"), "updatedAt", group.Get("updatedAt"),
	)
	return slices.Insert(out, place, any(node))
}

// members are the rows of a group. A run reads only the ones that carry state.
type members struct {
	ids, states []any
	users       float64
	// Taking a row stamps it.
	at any
}

func (m *members) turns() float64 {
	if m.users == 0 {
		return float64(len(m.ids))
	}
	return m.users
}

func (m *members) add(row any) {
	m.ids = append(m.ids, id(row))
	if obj(row).Get("role") == "user" {
		m.users++
	}
	if carriesState(obj(row)) {
		m.states = append(m.states, m.stateRow(obj(row)))
	}
}

func (t *Transcript) members(rows, sources []any, at any) *members {
	taken := &members{ids: []any{}, states: []any{}, at: at}
	for _, row := range t.Flat() {
		if obj(row).Get("role") != "compressedGroup" || !slices.Contains(sources, id(row)) {
			continue
		}
		old := obj(row)
		omitted := list(old.Get("compressedOmittedIds"))
		if turns, _ := old.Get("compressedTurnCount").(float64); turns < float64(len(omitted)) {
			taken.users += turns
		}
		taken.ids = append(taken.ids, omitted...)
		for _, member := range (&Transcript{Base: list(old.Get("compressedMessages"))}).Flat() {
			if !slices.Contains(omitted, id(member)) {
				if len(omitted) > 0 && obj(member).Get("role") == "user" {
					taken.users-- // The count has it already.
				}
				taken.add(member)
			} else if carriesState(obj(member)) {
				taken.states = append(taken.states, taken.stateRow(obj(member)))
			}
		}
	}
	for _, row := range t.Flat() {
		if slices.Contains(rows, id(row)) {
			taken.add(row)
		}
	}
	return taken
}

var (
	stateTools = []any{"lobe-activator", "builtin-skills", "lobe-skills"}
	stateAPIs  = []any{"activateSkill", "activateTools"}
)

func carriesState(row *js.Object) bool {
	if row.Get("role") != "tool" {
		return false
	}
	plugin := obj(row.Get("plugin"))
	return obj(row.Get("pluginState")).Has("todos") || slices.Contains(stateTools, plugin.Get("identifier")) && slices.Contains(stateAPIs, plugin.Get("apiName"))
}

func (m *members) stateRow(row *js.Object) *js.Object {
	plugin := obj(row.Get("plugin"))
	return js.Obj(
		"content", "", "createdAt", row.Get("createdAt"), "id", row.Get("id"),
		"plugin", js.Obj("apiName", plugin.Get("apiName"), "identifier", plugin.Get("identifier"), "type", plugin.Get("type")),
		"pluginState", js.Coalesce(row.Get("pluginState"), nil), "role", "tool", "updatedAt", m.at,
	)
}
