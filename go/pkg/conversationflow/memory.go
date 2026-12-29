package conversationflow

import (
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Memory is the conversation of a turn with a message that is not stored, such
// as the instruction to a member of a group. LobeHub reads the rows again before
// every step, which would lose that message. So it goes on with the messages it
// has in memory from start to end: single ones, in the form the runtime makes
// them. Where it reads the rows during the turn, it only adds what it lacks.
//
// The rules and the context engine see the difference: the answers and results
// of the turn have fewer fields, and an answer keeps the names of tools the way
// the model wrote them.
type Memory struct {
	// History is what the turn started with, or what a summary left of it. It
	// ends with the message that is not stored.
	History []any
	// Added are the answers and results of the turn since, and what the user
	// wrote meanwhile.
	Added []any
}

// Unstored reports whether a conversation has a message that is not stored.
func Unstored(messages []any) bool {
	return slices.ContainsFunc(messages, unstored)
}

func unstored(message any) bool {
	return js.Truthy(obj(message).Get("role")) && !js.Truthy(id(message))
}

// Rows are the messages of a conversation that are stored.
func Rows(messages []any) []any {
	return slices.DeleteFunc(slices.Clone(messages), unstored)
}

// Group makes the form a reader of the database sees out of single rows.
func Group(rows []any) []any {
	out := &Transcript{}
	for _, row := range rows {
		if obj(row).Get("role") == "compressedGroup" {
			out = &Transcript{Base: append(out.Messages(), row)}
		} else {
			out.Rows = append(out.Rows, row)
		}
	}
	return out.Messages()
}

// Messages are all of them.
func (m *Memory) Messages() []any { return slices.Concat(m.History, m.Added) }

// Put adds a message, or replaces the one with its ID that was added. It
// returns the place.
func (m *Memory) Put(message *js.Object) int {
	if at := slices.IndexFunc(m.Added, func(one any) bool { return id(one) == message.Get("id") }); at >= 0 {
		m.Added = slices.Clone(m.Added)
		m.Added[at] = message
		return at
	}
	m.Added = append(m.Added, message)
	return len(m.Added) - 1
}

// Find returns a message that was added, or nil.
func (m *Memory) Find(messageID string) *js.Object {
	for _, one := range m.Added {
		if id(one) == messageID {
			return obj(one)
		}
	}
	return nil
}

// Merge is mergePersistedMessages: the memory after LobeHub read the rows of the
// conversation, oldest first. After the message that is not stored come the
// results of the calls of the turn as they are stored, and the messages that
// joined it. Everything else stays as it is, and what others wrote, or wrote to
// others, is left out.
func (m *Memory) Merge(rows []any, run Run) *Memory {
	messages := m.Messages()
	prompt := lastPrompt(messages)
	known, own := map[any]bool{}, map[any]bool{}
	calls := map[[2]any]bool{}
	for i, message := range messages {
		if i <= prompt {
			known[id(message)] = true
			continue
		}
		own[id(message)] = true
		if obj(message).Get("role") == "assistant" {
			for _, call := range slices.Concat(list(obj(message).Get("tools")), list(obj(message).Get("tool_calls"))) {
				calls[[2]any{id(message), id(call)}] = true
			}
		}
	}
	// Rows up to the last one of the history are older than the turn.
	since := 0
	for i, row := range rows {
		if known[id(row)] {
			since = i + 1
		}
	}
	joined := run.joined(rows)
	at := prompt // The newest message of the turn seen so far. A new one follows it.
	for _, row := range rows[since:] {
		role := obj(row).Get("role")
		if own[id(row)] {
			place := slices.IndexFunc(messages, func(message any) bool { return id(message) == id(row) })
			if role == "tool" {
				messages[place] = row
			}
			at = max(at, place)
		} else if joined[id(row)] || role == "tool" && calls[[2]any{obj(row).Get("parentId"), obj(row).Get("tool_call_id")}] {
			at++
			messages = slices.Insert(messages, at, row)
		}
	}
	return m.with(messages)
}

// Run tells the rows of a turn apart from the rest of the conversation.
type Run struct {
	ID string
	// Answer is the row the turn started with. It does not name the turn before
	// a worker claimed it.
	Answer string
}

// joined is the part of findRunRowIds about messages of a user: the ones that
// joined this turn. Only one from before they named the turn is known by its
// place. One that names another turn, or null because it started its own, can
// still be stored below an answer of this one.
func (r Run) joined(rows []any) map[any]bool {
	answers, out := map[any]bool{}, map[any]bool{}
	for _, row := range rows {
		if obj(row).Get("role") == "assistant" && (r.ID != "" && obj(obj(row).Get("metadata")).Get("operationId") == r.ID || id(row) == r.Answer) {
			answers[id(row)] = true
		}
	}
	for _, row := range rows {
		metadata := obj(obj(row).Get("metadata"))
		if obj(row).Get("role") != "user" || !js.Truthy(metadata.Get("steer")) {
			continue
		}
		of := metadata.Get("steerOperationId")
		if js.IsUndefined(of) && answers[obj(row).Get("parentId")] || r.ID != "" && of == r.ID {
			out[id(row)] = true
		}
	}
	return out
}

// Without is the memory without messages that were added.
func (m *Memory) Without(ids ...string) *Memory {
	added := slices.DeleteFunc(slices.Clone(m.Added), func(message any) bool {
		own, _ := id(message).(string)
		return slices.Contains(ids, own)
	})
	return &Memory{History: m.History, Added: added}
}

// Compress is applyCompressionToMessages: the memory once a summary stands for
// some of the rows and for older summaries, see Transcript.Compress. It takes
// the place of the first one. Everything else stays where and as it was.
func (m *Memory) Compress(group *js.Object, taken, sources, rows []any) *Memory {
	var summary any
	for _, message := range (&Transcript{Base: rows}).Compress(group, taken, sources) {
		if id(message) == group.Get("id") {
			summary = message
		}
	}
	return m.with(replaced(m.Messages(), summary, func(message any) bool {
		return slices.Contains(taken, id(message)) || slices.Contains(sources, id(message))
	}))
}

// Member is the message by which a summary is known to cover this one: itself,
// or the last one of an older summary.
func Member(message any) any {
	if obj(message).Get("role") == "compressedGroup" {
		return obj(message).Get("lastMessageId")
	}
	return id(message)
}

// Shares reports whether a summary of these messages, which another turn wrote,
// is about the history this one has too. That always has a message of a user, or
// the summary that replaced it. Of the steps of the other turn, the memory can
// hold the empty answer it started with. The work in it was never part of this.
func (m *Memory) Shares(members []any) bool {
	return slices.ContainsFunc(m.Messages(), func(message any) bool {
		role := obj(message).Get("role")
		return (role == "user" || role == "compressedGroup") && !unstored(message) && slices.Contains(members, Member(message))
	})
}

// replaced has a summary in the place of the first message it covers, or in
// front when it covers none that is there.
func replaced(messages []any, summary any, covers func(message any) bool) []any {
	place := max(0, slices.IndexFunc(messages, covers))
	out := slices.DeleteFunc(slices.Clone(messages), covers)
	return slices.Insert(out, place, summary)
}

func (m *Memory) with(messages []any) *Memory {
	end := lastPrompt(messages) + 1
	return &Memory{History: slices.Clip(messages[:end]), Added: slices.Clone(messages[end:])}
}

// lastPrompt is the place of the last message of a user that is not stored.
func lastPrompt(messages []any) int {
	for i, message := range slices.Backward(messages) {
		if obj(message).Get("role") == "user" && unstored(message) {
			return i
		}
	}
	return -1
}
