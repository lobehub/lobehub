package transcript

import (
	"slices"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Memory is the conversation of a turn with a message that is not stored, such
// as the instruction to a member of a group. LobeHub reads the rows again before
// every step, which would lose that message. So it goes on with the messages it
// has in memory: single ones, in the form the runtime makes them. That lasts
// until something else makes it read the rows, and the message is gone then.
//
// The rules and the context engine see the difference: a limit of the history
// counts messages, where it otherwise counts an answer with all its steps as
// one, and the answers and results of the turn have fewer fields.
type Memory struct {
	// History is what the turn started with, or what a summary left. It has the
	// message without an ID.
	History []any
	// Added are the answers and results of the turn since.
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

// Rows are the messages as the database has them: those of the history and the
// rows the turn added since.
func (m *Memory) Rows(added []any) []any {
	history := slices.DeleteFunc(Rows(m.History), func(row any) bool {
		return slices.ContainsFunc(added, func(own any) bool { return id(own) == id(row) })
	})
	return append(history, Shown(added)...)
}

// Compress is the memory once a summary stands for some of the rows, see
// Transcript.Compress. LobeHub reads the rows again for it. They stay single
// ones, and the latest message of the user follows them if it is not stored.
func (m *Memory) Compress(group *js.Object, taken, sources, rows []any) *Memory {
	out, place := []any{}, 0
	for _, row := range rows {
		if slices.Contains(taken, id(row)) || slices.Contains(sources, id(row)) {
			place = len(out)
		} else {
			out = append(out, row)
		}
	}
	for _, message := range (&Transcript{Base: rows}).Compress(group, taken, sources) {
		if id(message) == group.Get("id") {
			out = slices.Insert(out, place, message)
		}
	}
	for _, message := range slices.Backward(m.History) {
		if obj(message).Get("role") == "user" {
			if unstored(message) {
				out = append(out, message)
			}
			break
		}
	}
	return &Memory{History: out}
}
