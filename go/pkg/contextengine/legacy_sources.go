package contextengine

import (
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// mostDocuments is how many documents a snapshot may list before it is worth
// finding out which of them it need not.
const mostDocuments = 200

// Until snapshots only listed what a prompt showed, these two recorded every
// document of the agent.
var unboundedProviders = map[string]bool{"AgentDocumentContextInjector": true, "AgentDocumentMessageInjector": true}

const documentPrefix = "document:"

// bindingOf is the ID of the binding that a source names, or "".
func bindingOf(source any) string {
	id, named := strings.CutPrefix(js.AsString(source), documentPrefix)
	if !named || len(id) != uuidLength || !isUUID(id) {
		return ""
	}
	return id
}

// ListsAllDocuments reports whether a snapshot can name documents that no
// request has shown.
func ListsAllDocuments(snapshot object) bool {
	return snapshot != nil && !js.Truthy(snapshot.Get("injectedSourcesOnly"))
}

// ListsTooMany reports whether the list of a snapshot is worth shortening.
func ListsTooMany(snapshot object) bool {
	if !ListsAllDocuments(snapshot) {
		return false
	}
	count := 0
	for _, source := range list(snapshot.Get("sourceIds")) {
		if bindingOf(source) != "" {
			count++
		}
	}
	return count > mostDocuments
}

// UnseenDocuments returns what has to be known of the snapshots of a
// conversation to shorten their lists: the answers of the ones to shorten, which
// bindings these name and no snapshot shows, and the ids that one does show. It
// is false when none is long enough. This is the part of
// `narrowLegacyDocumentSources` that needs no database.
func UnseenDocuments(snapshots []object) (answers, bindings, shown []string, long bool) {
	visible, named := newSet(), map[string]bool{}
	for _, snapshot := range snapshots {
		if ListsAllDocuments(snapshot) {
			answers = append(answers, js.AsString(snapshot.Get("invocationId")))
			long = long || ListsTooMany(snapshot)
		}
	}
	if !long {
		return nil, nil, nil, false
	}
	show := func(messages any) {
		for _, message := range list(messages) {
			addDocumentIDs(visible, string(js.Stringify(obj(message).Get("content"))))
		}
	}
	for _, snapshot := range snapshots {
		show(snapshot.Get("system"))
		for _, change := range list(snapshot.Get("changes")) {
			show(obj(change).Get("messages"))
			if unboundedProviders[js.AsString(obj(change).Get("key"))] {
				continue
			}
			for _, source := range list(obj(change).Get("sourceIds")) {
				named[js.AsString(source)] = true
			}
		}
	}
	unseen := newSet()
	for _, snapshot := range snapshots {
		if !ListsAllDocuments(snapshot) {
			continue
		}
		for _, source := range list(snapshot.Get("sourceIds")) {
			if id := bindingOf(source); id != "" && !visible.has[strings.ToLower(id)] && !named[js.AsString(source)] {
				unseen.add(id)
			}
		}
	}
	return answers, unseen.order, visible.order, true
}

// ListedDocuments are the documents in the lists of the snapshots that can name
// some that no request has shown, each once.
func ListedDocuments(snapshots []object) []string {
	out := newSet()
	for _, snapshot := range snapshots {
		if !ListsAllDocuments(snapshot) {
			continue
		}
		for _, source := range list(snapshot.Get("sourceIds")) {
			if bindingOf(source) != "" {
				out.add(js.AsString(source))
			}
		}
	}
	return out.order
}

// WithoutDocuments takes documents out of the lists of a snapshot, by the ids of
// their bindings. It has no others now that were not shown.
func WithoutDocuments(snapshot object, unused map[string]bool) object {
	used := func(sources any) []any {
		out := []any{}
		for _, source := range list(sources) {
			if id := bindingOf(source); id == "" || !unused[id] {
				out = append(out, source)
			}
		}
		return out
	}
	changes := []any{}
	for _, change := range list(snapshot.Get("changes")) {
		changes = append(changes, obj(change).With("sourceIds", used(obj(change).Get("sourceIds"))))
	}
	return snapshot.With("changes", changes, "injectedSourcesOnly", true, "sourceIds", used(snapshot.Get("sourceIds")))
}
