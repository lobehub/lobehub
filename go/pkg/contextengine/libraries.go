package contextengine

import (
	"context"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// libraryAPIs are the calls of library tools whose answer quotes nothing of what
// a library holds.
var libraryAPIs = []string{"addFiles", "createKnowledgeBase", "deleteKnowledgeBase", "listKnowledgeBases", "removeFiles"}

// carriers are fields with retrieved text, a summary, or what somebody else
// wrote.
var carriers = []string{
	"chunksList", "columns", "compressedMessages", "council", "members", "messages", "pinnedMessages",
	"ragQuery", "ragQueryId", "ragRawQuery", "signalCallbacks", "taskDetail", "tasks",
}

// IsLibrary tells the sources that are libraries.
func IsLibrary(source string) bool { return sourceType(source) == "knowledgeBase" }

// withoutLibraryText tells the calls whose result cannot be text of a library.
func withoutLibraryText(call any, current func(string) string) bool {
	named := obj(call)
	identifier, api := named.Get("identifier"), named.Get("apiName")
	if name, ok := isString(obj(named.Get("function")).Get("name")); ok {
		// An answer that was never stored has the name the model gets.
		tool, rest, _ := strings.Cut(name, "____")
		name, _, _ = strings.Cut(rest, "____")
		identifier, api = tool, name
	}
	tool, ok := isString(identifier)
	if !ok {
		return false
	}
	switch current(tool) {
	// The question tool has both names: a host from before its rename does not turn the
	// former into the current one.
	case "builtin-calculator", "builtin-user-interaction", "lobe-activator", "lobe-user-interaction", "lobe-web-browsing":
		return true
	case "builtin-knowledge-base", "lobe-agent-documents":
		name, ok := isString(api)
		return ok && slices.Contains(libraryAPIs, name)
	}
	return false
}

// hasBakedContext reports a message that was stored together with the context of
// its request, which can include retrieved text.
func hasBakedContext(message object) bool {
	content := message.Get("content")
	if s, ok := isString(content); ok {
		return strings.Contains(s, systemContextStart)
	}
	return !js.Nullish(content) && strings.Contains(string(js.Stringify(content)), systemContextStart)
}

// mayHoldLibraryText is mayHoldLibraryText of LobeHub. Only what is known not to
// hold text of a library is told apart: the words of the user, answers of the
// agent itself, and calls that quote no library. All else counts as holding it.
func mayHoldLibraryText(message any, actor string, current func(string) string) bool {
	holds, top := false, obj(message)
	walk(message, func(node object) {
		if holds {
			return
		}
		metadata := obj(node.Get("metadata"))
		holds = js.Truthy(metadata.Get("agentSender")) || js.Truthy(metadata.Get("signal")) ||
			slices.ContainsFunc(carriers, func(key string) bool {
				value := node.Get(key)
				items, isList := js.AsArray(value)
				return isList && len(items) > 0 || !isList && js.Truthy(value)
			}) ||
			slices.ContainsFunc(slices.Concat(list(node.Get("tools")), list(node.Get("tool_calls"))), func(call any) bool {
				return !withoutLibraryText(call, current)
			})
		if holds {
			return
		}
		switch kind := node.Get("role"); kind {
		case "user":
			holds = hasBakedContext(node)
		case "assistant", "assistantGroup":
			agent := node.Get("agentId")
			holds = js.Truthy(agent) && !sameValue(agent, actor)
		case "tool":
			holds = !withoutLibraryText(node.Get("plugin"), current)
		default:
			// A call, its result or a block of a grouped answer is judged with the
			// message it is in.
			holds = !js.IsUndefined(kind) || node == top
		}
	})
	return holds
}

// lostOnlyDeletedLibraries reports whether libraries that were deleted, and not
// merely closed to the user, are all that was lost. A host that cannot tell them
// apart answers nothing, and they count as closed.
func lostOnlyDeletedLibraries(ctx context.Context, revoked []string, find func(context.Context, []string) ([]string, error)) (bool, error) {
	isOther := func(source string) bool { return !IsLibrary(source) }
	if find == nil || len(revoked) == 0 || slices.ContainsFunc(revoked, isOther) {
		return false, nil
	}
	deleted, err := find(ctx, revoked)
	return err == nil && !slices.ContainsFunc(revoked, func(source string) bool { return !slices.Contains(deleted, source) }), err
}

// OnlyLibrariesGone reports whether rows can still be read as a whole although
// sources of them are revoked: only libraries that were deleted are, and no row
// can hold their text. The input is the one of the requests of the turn.
func OnlyLibrariesGone(ctx context.Context, input Input, rows []any, revoked []string, find func(context.Context, []string) ([]string, error)) (bool, error) {
	p := &params{renamed: obj(input.Get("renamedTools"))}
	actor := js.AsString(obj(input.Get("contextReplay")).Get("actorId"))
	if slices.ContainsFunc(rows, func(row any) bool { return mayHoldLibraryText(row, actor, p.current) }) {
		return false, nil
	}
	return lostOnlyDeletedLibraries(ctx, revoked, find)
}
