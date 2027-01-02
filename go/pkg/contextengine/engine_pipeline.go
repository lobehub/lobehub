package contextengine

import (
	"fmt"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	systemContextStart = "<!-- SYSTEM CONTEXT (NOT PART OF USER QUERY) -->"
	systemContextEnd   = "<!-- END SYSTEM CONTEXT -->"
	contextInstruction = `<context.instruction>following part contains context information injected by the system. Please follow these instructions:

1. Always prioritize handling user-visible content.
2. the context is only required when user's queries rely on it.
</context.instruction>`
)

// state is what passes from one stage to the next. Messages are never changed
// in place: a stage replaces the ones it changes in a cloned list.
type state struct {
	messages []any
	metadata object
}

func (s *state) clone() *state {
	return &state{messages: slices.Clone(s.messages), metadata: s.metadata.Clone()}
}

type stage struct {
	name string
	run  func(*state) (*state, error)
}

// plain is a stage that cannot fail.
func plain(name string, run func(*state) *state) stage {
	return stage{name, func(s *state) (*state, error) { return run(s), nil }}
}

// StageError names the stage that failed, with the text the TypeScript
// pipeline reports.
type StageError struct {
	Stage string
	Err   error
}

func (e *StageError) Error() string {
	return fmt.Sprintf("Processor [%s] execution failed: %s", e.Stage, e.Err)
}

func (e *StageError) Unwrap() error { return e.Err }

func runStages(stages []stage, s *state, observe func(name string, s *state)) (*state, error) {
	for _, stage := range stages {
		next, err := stage.run(s)
		if err != nil {
			return nil, &StageError{Stage: stage.name, Err: err}
		}
		s = next
		if observe != nil {
			observe(stage.name, s)
		}
	}
	return s, nil
}

func role(message object) string { return js.AsString(message.Get("role")) }

func indexOfRole(messages []any, want string) int {
	return slices.IndexFunc(messages, func(m any) bool { return role(obj(m)) == want })
}

func lastIndexOfRole(messages []any, want string) int {
	for i := len(messages) - 1; i >= 0; i-- {
		if role(obj(messages[i])) == want {
			return i
		}
	}
	return -1
}

func lastTextPart(content []any) int {
	for i := len(content) - 1; i >= 0; i-- {
		if obj(content[i]).Get("type") == "text" {
			return i
		}
	}
	return -1
}

func textPart(content string) object { return js.Obj("text", content, "type", "text") }

// injected is the shape of a message the engine adds.
func (e *engine) injected(content, id, role string, meta ...any) object {
	message := js.Obj("content", content, "createdAt", e.now, "id", id+text(e.now))
	if len(meta) > 0 {
		message.Set("meta", js.Obj(meta...))
	}
	return message.Set("role", role).Set("updatedAt", e.now)
}

// systemRole is BaseSystemRoleProvider: it appends to the first system message.
func (e *engine) systemRole(name string, build func(*state) string, injected func(metadata object, content string)) stage {
	return plain(name, func(s *state) *state {
		e.partItems = nil
		content := build(s)
		if js.Trim(content) == "" {
			return s
		}
		s = s.clone()
		e.additions.system = append(e.additions.system, Part{Source: name, Text: content, Items: e.partItems})
		if at := indexOfRole(s.messages, "system"); at >= 0 {
			existing := obj(s.messages[at])
			joined := content
			if before := existing.Get("content"); js.Truthy(before) {
				joined = text(before) + "\n\n" + content
			}
			s.messages[at] = existing.With("content", joined)
		} else {
			s.messages = slices.Insert(s.messages, 0, any(e.injected(content, "system-"+name+"-", "system")))
		}
		if injected != nil {
			injected(s.metadata, content)
		}
		return s
	})
}

// flag marks in the metadata that a provider added something.
func flag(name string) func(object, string) {
	return func(metadata object, _ string) { metadata.Set(name, true) }
}

// appendText adds a paragraph to an injected message and stamps it.
func (e *engine) appendText(message object, content string) object {
	return message.With("content", text(message.Get("content"))+"\n\n"+content, "updatedAt", e.now)
}

// firstUser is BaseFirstUserContentProvider: everything goes into one message
// before the first user message.
func (e *engine) firstUser(name string, build func(*state) string, after func(*state) *state) stage {
	return plain(name, func(s *state) *state {
		if content := build(s); content != "" {
			s = s.clone()
			at := slices.IndexFunc(s.messages, func(m any) bool {
				return obj(obj(m).Get("meta")).Get("systemInjection") == true
			})
			if at >= 0 {
				s.messages[at] = e.appendText(obj(s.messages[at]), content)
			} else if at = indexOfRole(s.messages, "user"); at >= 0 {
				s.messages = slices.Insert(s.messages, at, any(e.injected(content, "system-injection-", "user", "systemInjection", true)))
			}
			if at >= 0 {
				e.additions.firstUser = append(e.additions.firstUser, Part{Source: name, Text: content})
			}
		}
		if after != nil {
			s = after(s)
		}
		return s
	})
}

// marks sets metadata after a provider ran.
func marks(pairs ...any) func(*state) *state {
	return func(s *state) *state {
		for i := 0; i+1 < len(pairs); i += 2 {
			s.metadata.Set(pairs[i].(string), pairs[i+1])
		}
		return s
	}
}

func hasContextWrapper(text string) bool {
	return strings.Contains(text, systemContextStart) && strings.Contains(text, systemContextEnd)
}

func contextBlock(content, kind string) string {
	return "<" + kind + ">\n" + content + "\n</" + kind + ">"
}

func wrapContext(content, kind string) string {
	return systemContextStart + "\n" + contextInstruction + "\n" + contextBlock(content, kind) + "\n" + systemContextEnd
}

// addContext puts a block into the text's wrapper. Without one it adds the
// given alternative as a paragraph.
func addContext(existing, block, alternative string) string {
	if !hasContextWrapper(existing) {
		return existing + "\n\n" + alternative
	}
	at := strings.LastIndex(existing, systemContextEnd)
	return existing[:at] + block + "\n" + existing[at:]
}

// appendContext adds a block to a user message, inside the wrapper when the
// message has one.
func appendContext(message object, block, alternative string) object {
	switch current := message.Get("content").(type) {
	case string:
		return message.With("content", addContext(current, block, alternative))
	case []any:
		next := slices.Clone(current)
		if at := lastTextPart(current); at >= 0 {
			part := obj(next[at])
			next[at] = part.With("text", addContext(text(part.Get("text")), block, alternative))
		} else {
			next = append(next, textPart(alternative))
		}
		return message.With("content", next)
	}
	return message
}

type userContent struct {
	content, kind, prefix string
}

// everyUser is BaseEveryUserContentProvider: each user message can get its own
// context block and a prefix.
func everyUser(name string, build func(message object) *userContent) stage {
	changes := name == "AgentDocumentChangesInjector" || name == "SkillChangesInjector" || name == "SandboxChangesInjector"
	return plain(name, func(s *state) *state {
		s = s.clone()
		count := 0
		for i, item := range s.messages {
			message := obj(item)
			if role(message) != "user" && !(changes && PromptRole(message) == "user") {
				continue
			}
			result := build(message)
			if result == nil {
				continue
			}
			if result.content != "" {
				message = appendContext(message, contextBlock(result.content, result.kind), wrapContext(result.content, result.kind))
			}
			if result.prefix != "" {
				prefix := result.prefix + "\n\n"
				if content, ok := isString(message.Get("content")); ok {
					message = message.With("content", prefix+content)
				} else {
					message = message.With("content", append([]any{textPart(prefix)}, list(message.Get("content"))...))
				}
			}
			s.messages[i] = message
			count++
		}
		if count > 0 {
			s.metadata.Set(name+"InjectedCount", float64(count))
		}
		return s
	})
}
