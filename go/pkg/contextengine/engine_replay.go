package contextengine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// With replay, the context a request adds is recorded in a snapshot on the
// answer. Later requests put it back where it was and only add what changed, so
// the start of the prompt never changes.

var childKeys = []string{"children", "members", "tasks", "compressedMessages", "pinnedMessages", "messages", "tools", "result"}

// walk visits every message inside a value.
func walk(value any, visit func(object)) {
	if items, ok := js.AsArray(value); ok {
		for _, item := range items {
			walk(item, visit)
		}
		return
	}
	node := obj(value)
	if node == nil {
		return
	}
	visit(node)
	for key, child := range node.All() {
		if slices.Contains(childKeys, key) {
			walk(child, visit)
		}
	}
}

// ReplayMessageIDs is contextReplayMessageIds: the ids of all messages, nested
// ones included.
func ReplayMessageIDs(messages []any) []string {
	ids := newSet()
	walk(messages, func(node object) {
		if id, ok := isString(node.Get("id")); ok {
			ids.add(id)
		}
	})
	return ids.order
}

// WithReplays is withContextReplays: it attaches each message's own snapshot
// and removes any the message came with.
func WithReplays(messages []any, snapshots *js.Object) []any {
	next, _ := attachReplays(messages, snapshots).([]any)
	return next
}

func attachReplays(value any, snapshots object) any {
	if items, ok := js.AsArray(value); ok {
		next := make([]any, len(items))
		for i, item := range items {
			next[i] = attachReplays(item, snapshots)
		}
		return next
	}
	node := obj(value)
	if node == nil {
		return value
	}
	if id, ok := isString(node.Get("id")); ok {
		metadata := js.Obj()
		if before := obj(node.Get("metadata")); before != nil {
			metadata = before.Without("contextReplay")
		}
		copied := js.Obj("contextReplay", snapshots.Get(id))
		copyTruthy(metadata, copied, "contextReplay")
		node = node.With("metadata", metadata)
	} else {
		node = node.Clone()
	}
	for _, key := range childKeys {
		if node.Has(key) {
			node.Set(key, attachReplays(node.Get(key), snapshots))
		}
	}
	return node
}

// snapshotsOf is contextReplaySnapshots.
func snapshotsOf(messages any) []any {
	var snapshots []any
	walk(messages, func(node object) {
		snapshot := obj(node.Get("metadata"))
		if snapshot = obj(snapshot.Get("contextReplay")); snapshot != nil && sameValue(snapshot.Get("invocationId"), node.Get("id")) {
			snapshots = append(snapshots, snapshot)
		}
	})
	return snapshots
}

type documentRead struct{ agent, document string }

// documentReads is collectDocumentReads: which agent read which document.
func documentReads(messages []any) []documentRead {
	r := &revocations{callers: map[string]string{}}
	for _, message := range messages {
		r.addCallers(obj(message), "")
	}
	var reads []documentRead
	seen := map[documentRead]bool{}
	add := func(agent string, identifier, api, arguments, state any) {
		for _, id := range readDocumentIDs(identifier, api, arguments, state) {
			if read := (documentRead{agent, id}); !seen[read] {
				seen[read] = true
				reads = append(reads, read)
			}
		}
	}
	var visit func(message object, inherited string)
	visit = func(message object, inherited string) {
		if message == nil {
			return
		}
		agent := agentOf(message, inherited)
		if plugin := obj(message.Get("plugin")); role(message) == "tool" && plugin != nil {
			add(r.readerOf(message, inherited), plugin.Get("identifier"), plugin.Get("apiName"), plugin.Get("arguments"), message.Get("pluginState"))
		}
		for _, item := range list(message.Get("tools")) {
			if call := obj(item); call != nil {
				add(agent, call.Get("identifier"), call.Get("apiName"), call.Get("arguments"), obj(call.Get("result")).Get("state"))
			}
		}
		for _, key := range nestedKeys {
			for _, nested := range list(message.Get(key)) {
				visit(obj(nested), agent)
			}
		}
	}
	for _, message := range messages {
		visit(obj(message), "")
	}
	return reads
}

func documentsRead(messages []any) []string {
	var ids []string
	for _, read := range documentReads(messages) {
		ids = append(ids, "document-read:"+read.document)
	}
	return ids
}

// SourcesOf lists the documents and files that messages hold text of.
func SourcesOf(messages []any) []string {
	return append(attachmentSources(messages), documentsRead(messages)...)
}

func revision(narrative, tagline any) string {
	sum := sha256.Sum256([]byte(strings.ToValidUTF8(string(js.Stringify([]any{first(narrative, ""), first(tagline, "")})), "\uFFFD")))
	return hex.EncodeToString(sum[:])
}

var memoryKinds = []string{"activities", "contexts", "identities", "preferences"}

func memorySource(kind string, item any) string {
	if id := obj(item).Get("id"); js.Truthy(id) {
		return "memory:" + kind + ":" + text(id)
	}
	return "unverified-memory:" + revision(string(js.Stringify(item)), nil)
}

func personaSource(persona object) string {
	if id := persona.Get("id"); js.Truthy(id) {
		return "memory-persona:" + text(id)
	}
	return "unverified-memory:" + revision(persona.Get("narrative"), persona.Get("tagline"))
}

func memorySources(memories object) []string {
	var ids []string
	for _, kind := range memoryKinds {
		for _, item := range list(memories.Get(kind)) {
			ids = append(ids, memorySource(kind, item))
		}
	}
	if persona := memories.Get("persona"); js.Truthy(persona) {
		ids = append(ids, personaSource(obj(persona)))
	}
	return ids
}

func allowedMemories(memories object, denied *set) object {
	if memories == nil {
		return nil
	}
	memories = memories.Clone()
	for _, kind := range memoryKinds {
		if items, ok := js.AsArray(memories.Get(kind)); ok {
			kept := []any{}
			for _, item := range items {
				if !denied.has[memorySource(kind, item)] {
					kept = append(kept, item)
				}
			}
			memories.Set(kind, kept)
		}
	}
	if persona := memories.Get("persona"); js.Truthy(persona) && denied.has[personaSource(obj(persona))] {
		memories.Set("persona", js.Undefined)
	}
	return memories
}

func sourceType(source string) string {
	kind, _, _ := strings.Cut(source, ":")
	return kind
}

// IsWithholdable tells the sources that can be left out on their own from the
// ones whose loss drops the history.
func IsWithholdable(source string) bool {
	switch sourceType(source) {
	case "document-read", "memory", "memory-persona", "unverified-memory", "skill", "tool":
		return true
	}
	return false
}

// isLocalSource tells the sources the input itself proves.
func isLocalSource(source string) bool {
	switch sourceType(source) {
	case "unverified-memory", "skill", "tool":
		return true
	}
	return false
}

func prefixed(prefix string, items []any, key string) []string {
	var ids []string
	for _, item := range items {
		ids = append(ids, prefix+text(obj(item).Get(key)))
	}
	return ids
}

// sourceMap is an ordered map from a provider to the ids of its sources.
type sourceMap struct {
	order []string
	ids   map[string][]string
}

func (m *sourceMap) set(provider string, ids []string) {
	if _, ok := m.ids[provider]; !ok {
		m.order = append(m.order, provider)
	}
	m.ids[provider] = ids
}

func (m *sourceMap) all() []string {
	var all []string
	for _, provider := range m.order {
		all = append(all, m.ids[provider]...)
	}
	return all
}

func sourcesOfSnapshot(snapshot any) []string {
	return setOf(list(obj(snapshot).Get("sourceIds"))).order
}

func startsWithAny(source string, prefixes ...string) bool {
	return slices.ContainsFunc(prefixes, func(prefix string) bool { return strings.HasPrefix(source, prefix) })
}

// HistoryReset says why the earlier conversation was left out of a request.
type HistoryReset struct {
	InvalidatedSnapshots int
	KeptMessages         int
	Requested            bool
	RevokedSourceIDs     []string
	TotalMessages        int
}

// ErrSourceRevoked reports that a request that was sent before used a source
// that is no longer allowed.
var ErrSourceRevoked = errors.New("Context source access changed; start a new invocation instead of retrying revoked input")

// withoutSystemContext leaves out each block from its start to the next end. A
// text can have many megabytes, so nothing looks at every letter of it.
func withoutSystemContext(s string) string {
	var b strings.Builder
	for {
		before, block, begins := strings.Cut(s, systemContextStart)
		_, after, ends := strings.Cut(block, systemContextEnd)
		if !begins || !ends {
			if b.Len() == 0 {
				return s
			}
			b.WriteString(s)
			return b.String()
		}
		b.WriteString(before)
		s = after
	}
}

// prepareReplay checks what the history and the context were made from, and
// takes out what is no longer allowed.
func (e *engine) prepareReplay(ctx context.Context) error {
	p, replay := &e.params, e.params.replay
	committed := obj(replay.Get("committedSnapshot"))
	boundary := committed.Get("historyStartId")
	if js.Nullish(boundary) {
		boundary = js.Undefined
		for _, snapshot := range snapshotsOf(p.messages) {
			if start := obj(snapshot).Get("historyStartId"); js.Truthy(start) {
				boundary = start
			}
		}
	}
	visible := p.messages
	if js.Truthy(boundary) {
		if start := slices.IndexFunc(visible, func(m any) bool { return slices.Contains(ReplayMessageIDs([]any{m}), text(boundary)) }); start >= 0 {
			visible = visible[start:]
		}
	}

	e.currentUserMessage = currentUserMessage(visible)
	documents := e.documentSources(visible)
	var held object
	if e.env.FindHeldDocuments != nil {
		if named := namedDocuments(visible); len(named) > 0 {
			var err error
			if held, err = e.env.FindHeldDocuments(ctx, named); err != nil {
				return fmt.Errorf("find the documents tools named: %w", err)
			}
		}
	}
	// Only documents the prompt is built from. What a run saved is bound to the
	// agent too, and the next agent of a group does not hold it.
	listed, toolNamed := map[any]bool{}, newSet()
	for _, item := range p.documents {
		listed[obj(item).Get("id")] = true
	}
	for _, refs := range held.All() {
		for _, ref := range list(refs) {
			if listed[ref] {
				toolNamed.add("document:" + text(ref))
			}
		}
	}
	reads := documentReads(visible)
	sources := &sourceMap{ids: map[string][]string{}}
	sources.set("Attachments", attachmentSources(visible))
	sources.set("HistoricalDocumentReads", documentsRead(visible))
	for _, provider := range documents.order {
		sources.set(provider, documents.ids[provider])
	}
	sources.set("ToolNamedDocuments", toolNamed.order)
	sources.set("ActiveTopicDocumentContextInjector", nil)
	if active := obj(p.initialContext.Get("activeTopicDocument")); active != nil {
		sources.set("ActiveTopicDocumentContextInjector", []string{"document:" + text(first(active.Get("agentDocumentId"), active.Get("documentId")))})
	}
	sources.set("DocumentReferenceContextInjector", prefixed("document:", p.documentReferences, "documentId"))
	sources.set("TopicReferenceContextInjector", prefixed("topic:", p.topicReferences, "topicId"))
	sources.set("GoalContextSyntheticInjector", nil)
	if goal := obj(p.initialContext.Get("goalOverview")).Get("goalId"); js.Truthy(goal) {
		sources.set("GoalContextSyntheticInjector", []string{"goal:" + text(goal)})
	}
	sources.set("KnowledgeInjector", append(prefixed("file:", list(p.knowledge.Get("fileContents")), "fileId"), prefixed("knowledgeBase:", list(p.knowledge.Get("knowledgeBases")), "id")...))
	sources.set("UserMemoryInjector", memorySources(p.memories))
	sources.set("SkillContextProvider", prefixed("skill:", p.enabledSkills, "identifier"))
	sources.set("ToolSystemRoleProvider", prefixed("tool:", p.manifests, "identifier"))
	for provider, ids := range obj(replay.Get("sourceIdsByProvider")).All() {
		sources.set(provider, setOf(list(ids)).order)
	}

	historical := snapshotsOf(visible)
	var inherited []string
	for _, snapshot := range historical {
		inherited = append(inherited, sourcesOfSnapshot(snapshot)...)
	}
	local := newSet(sources.all()...)
	ids := newSet(sources.all()...)
	ids.add(documents.all()...)
	ids.add(documentsRead(visible)...)
	ids.add(inherited...)
	ids.add(sourcesOfSnapshot(committed)...)
	checked := setOf(list(replay.Get("revokedSourceIds"))).order
	if e.env.ValidateSources != nil {
		remote := slices.DeleteFunc(slices.Clone(ids.order), isLocalSource)
		revoked, err := e.env.ValidateSources(ctx, remote)
		if err != nil {
			return fmt.Errorf("validate context sources: %w", err)
		}
		checked = append(checked, revoked...)
	}

	// The scope of a read is the agent whose own list of revoked documents
	// applies to it, "" for the shared list.
	withheld := map[string]*set{}
	for _, item := range p.revokedReads {
		read := obj(item)
		scope := ""
		if js.Truthy(read.Get("agentId")) {
			scope = text(read.Get("agentId"))
		}
		withheld[scope] = setOf(slices.Concat(list(read.Get("documentIds")), list(read.Get("agentDocumentReadIds")), list(read.Get("unverifiedIds"))))
	}
	scopeOf := func(agent string) string {
		if withheld[agent] != nil {
			return agent
		}
		return ""
	}
	actor := js.AsString(replay.Get("actorId"))
	actorScope := scopeOf(actor)
	isWithheld := func(read documentRead) bool {
		scope := withheld[scopeOf(read.agent)]
		return scope != nil && scope.has[read.document]
	}
	actorWithheld := withheld[actorScope]
	if actorWithheld == nil {
		actorWithheld = newSet()
	}

	compressed := newSet()
	var denied []string
	for _, read := range reads {
		if isWithheld(read) {
			denied = append(denied, "document-read:"+read.document)
		}
	}
	for _, item := range visible {
		group := obj(item)
		if role(group) != "compressedGroup" {
			continue
		}
		already := setOf(list(obj(group.Get("metadata")).Get("withheldDocumentReads")))
		for _, read := range documentReads(slices.Concat(list(group.Get("compressedMessages")), list(group.Get("pinnedMessages")))) {
			if already.has[read.document] {
				continue
			}
			compressed.add("document-read:" + read.document)
			if isWithheld(read) {
				denied = append(denied, "document-read:"+read.document)
			}
		}
		for _, snapshot := range snapshotsOf(group) {
			for _, source := range sourcesOfSnapshot(snapshot) {
				if document, ok := strings.CutPrefix(source, "document-read:"); !ok || !already.has[document] {
					compressed.add(source)
				}
			}
		}
	}
	for _, id := range actorWithheld.order {
		if !slices.ContainsFunc(reads, func(read documentRead) bool { return read.document == id && !isWithheld(read) }) {
			denied = append(denied, "document-read:"+id)
		}
	}
	all := newSet(checked...)
	for _, source := range ids.order {
		if p.memories == nil && startsWithAny(source, "memory:", "memory-persona:") {
			all.add(source)
		}
	}
	for _, source := range ids.order {
		if isLocalSource(source) && !local.has[source] {
			all.add(source)
		}
	}
	all.add(denied...)

	// A read can be withheld alone only where its text is still in one tool
	// result that the actor itself asked for.
	replaceable := func(source string) bool {
		return !compressed.has[source] && !slices.ContainsFunc(reads, func(read documentRead) bool {
			return "document-read:"+read.document == source && !isWithheld(read) &&
				!(actor != "" && read.agent == actor) && !(actorScope == "" && read.agent == "")
		})
	}
	revoked := newSet()
	for _, source := range all.order {
		if !IsWithholdable(source) || strings.HasPrefix(source, "document-read:") && !replaceable(source) {
			revoked.add(source)
		}
	}
	usesRevoked := func(snapshot any) bool {
		return js.Truthy(obj(snapshot).Get("invalidated")) ||
			slices.ContainsFunc(sourcesOfSnapshot(snapshot), func(source string) bool { return revoked.has[source] })
	}
	if committed != nil && usesRevoked(committed) {
		return ErrSourceRevoked
	}

	invalidated := 0
	for _, snapshot := range historical {
		if js.Truthy(obj(snapshot).Get("invalidated")) {
			invalidated++
		}
	}
	requested := js.Truthy(replay.Get("resetHistory"))
	reset := requested || len(revoked.order) > 0 || invalidated > 0
	at := lastIndexOfRole(visible, "user")
	var turn []any
	if reset && at >= 0 {
		turn = e.currentTurn(visible[at+1:], held, revoked, usesRevoked)
	}
	// Nobody lost the right to read a deleted library. When nothing a reset would
	// drop can hold its text, only the library itself is withheld. A reset would
	// also drop the call that deleted it, and the run would repeat that call.
	withheldOnly := false
	if len(revoked.order) > 0 && !requested && invalidated == 0 && !e.dropsLibraryText(visible, at, turn, actor) {
		var err error
		if withheldOnly, err = lostOnlyDeletedLibraries(ctx, revoked.order, e.env.FindDeletedSources); err != nil {
			return fmt.Errorf("find the deleted sources: %w", err)
		}
		reset = !withheldOnly
	}
	total := len(p.messages)
	p.messages = visible
	if reset {
		boundary = js.Undefined
		p.messages = []any{}
		if at >= 0 {
			latest := obj(visible[at])
			boundary = latest.Get("id")
			content := latest.Get("content")
			if s, ok := isString(content); ok {
				content = js.Trim(withoutSystemContext(s))
			}
			p.messages = append([]any{latest.With("content", content)}, turn...)
		}
		e.reset = &HistoryReset{InvalidatedSnapshots: invalidated, KeptMessages: len(p.messages), Requested: requested, RevokedSourceIDs: revoked.order, TotalMessages: total}
		for i, item := range p.messages {
			message := obj(item)
			for _, key := range []string{"fileList", "imageList", "audioList", "videoList"} {
				if files, ok := js.AsArray(message.Get(key)); ok {
					message = message.With(key, filter(files, func(file object) bool { return !revoked.has["file:"+text(file.Get("id"))] }))
				}
			}
			p.messages[i] = message
		}
		inherited = nil
	}

	allowed := func(source string) bool { return !all.has[source] }
	allowedHere := func(source string) bool {
		document, ok := strings.CutPrefix(source, "document:")
		return allowed(source) && !(ok && actorWithheld.has[document])
	}
	sources.set("InheritedInputSources", slices.DeleteFunc(inherited, func(source string) bool { return !allowed(source) }))
	var failed []string
	for _, source := range checked {
		if document, ok := strings.CutPrefix(source, "document-read:"); ok && !revoked.has[source] {
			failed = append(failed, document)
		}
	}
	if failed != nil {
		p.revokedReads = withholdFor(p.revokedReads, actorScope, failed)
	}
	p.memories = allowedMemories(p.memories, all)
	if reset {
		p.documentChanges, p.skillChanges = nil, nil
	}
	lost := func(provider string, allowed func(string) bool) bool {
		return slices.ContainsFunc(sources.ids[provider], func(source string) bool { return !allowed(source) })
	}
	drop := func(key string) { p.initialContext = p.initialContext.With(key, js.Undefined) }
	if p.initialContext == nil {
		p.initialContext = js.Obj()
	}
	if lost("ProjectContextInjector", allowed) {
		p.projectInstructions = nil
		drop("projectContext")
	}
	if lost("TaskManagerContextInjector", allowed) {
		drop("taskManager")
	}
	if lost("ActiveTopicDocumentContextInjector", allowedHere) {
		drop("activeTopicDocument")
	}
	if lost("GoalContextSyntheticInjector", allowed) {
		drop("goalOverview")
	}
	keep := func(items []any, prefix, key string, allowed func(string) bool) []any {
		return filter(items, func(item object) bool { return allowed(prefix + text(item.Get(key))) })
	}
	p.documents = filter(p.documents, func(d object) bool { return !js.Truthy(d.Get("id")) || allowedHere("document:"+text(d.Get("id"))) })
	p.documentReferences = keep(p.documentReferences, "document:", "documentId", allowedHere)
	p.topicReferences = keep(p.topicReferences, "topic:", "topicId", allowed)
	p.knowledge = js.Obj("fileContents", keep(list(p.knowledge.Get("fileContents")), "file:", "fileId", allowed),
		"knowledgeBases", keep(list(p.knowledge.Get("knowledgeBases")), "knowledgeBase:", "id", allowed))

	for _, provider := range sources.order {
		sources.ids[provider] = slices.DeleteFunc(slices.Clone(sources.ids[provider]), func(source string) bool { return !allowedHere(source) })
	}
	e.injectable = injectable{}
	for _, source := range documents.all() {
		if allowedHere(source) {
			e.injectable[strings.TrimPrefix(source, "document:")] = true
		}
	}
	out := newSet()
	for _, source := range all.order {
		if IsWithholdable(source) || withheldOnly && revoked.has[source] {
			out.add(source)
		}
	}
	e.replay = &replayer{engine: e, input: replay, historyStart: boundary, sources: sources, withheld: out, committed: committed, invocation: text(replay.Get("invocationId")),
		injectedOnly: !slices.ContainsFunc(historical, func(snapshot any) bool { return !js.Truthy(obj(snapshot).Get("injectedSourcesOnly")) })}
	return nil
}

func attachmentSources(messages []any) []string {
	ids := newSet()
	walk(messages, func(node object) {
		for _, key := range []string{"fileList", "imageList", "audioList", "videoList"} {
			for _, file := range list(node.Get(key)) {
				if id, ok := isString(obj(file).Get("id")); ok {
					ids.add("file:" + id)
				}
			}
		}
	})
	return ids.order
}

// currentTurn keeps the running turn's messages, except calls that depend on a
// revoked source together with their results.
func (e *engine) currentTurn(messages []any, held object, sources *set, usesRevoked func(any) bool) []any {
	answeredFromRevoked := func(message any) bool { return slices.ContainsFunc(snapshotsOf(message), usesRevoked) }
	dependsOnRevoked := func(message any) bool {
		return answeredFromRevoked(message) || slices.ContainsFunc(documentReads([]any{message}), func(read documentRead) bool {
			return sources.has["document-read:"+read.document] || sources.has["document:"+read.document]
		})
	}
	lastRevokedAnswer := -1
	for i, item := range slices.Backward(messages) {
		if answeredFromRevoked(item) {
			lastRevokedAnswer = i
			break
		}
	}
	// The binding of a deleted document cannot be looked up any more. So a
	// document tool's result that an answer from a revoked source could see goes
	// when it names an id that is no document of the agent now. Later results
	// stay: without them the run would repeat its calls in every step.
	namesRevoked := func(i int, message object) bool {
		return slices.ContainsFunc(namedDocuments([]any{message}), func(id string) bool {
			refs, known := js.AsArray(held.Get(id))
			return slices.ContainsFunc(append([]any{id}, refs...), func(ref any) bool { return sources.has["document:"+text(ref)] }) ||
				!known && e.env.FindHeldDocuments != nil && i < lastRevokedAnswer && e.params.isDocumentTool(obj(message.Get("plugin")).Get("identifier"))
		})
	}
	revoked, dropped := map[any]bool{}, map[any]bool{}
	for i, item := range messages {
		message := obj(item)
		if id := js.AsString(message.Get("tool_call_id")); role(message) == "tool" && id != "" && (dependsOnRevoked(item) || namesRevoked(i, message)) {
			revoked[id] = true
		}
	}
	var kept []any
	for _, item := range messages {
		message := obj(item)
		if role(message) == "tool" {
			if !dropped[js.AsString(message.Get("tool_call_id"))] {
				kept = append(kept, item)
			}
			continue
		}
		var calls []string
		for _, tool := range list(message.Get("tools")) {
			if id := js.AsString(obj(tool).Get("id")); id != "" {
				calls = append(calls, id)
			}
		}
		if dependsOnRevoked(item) || slices.ContainsFunc(calls, func(id string) bool { return revoked[id] }) {
			for _, id := range calls {
				dropped[id] = true
			}
			continue
		}
		kept = append(kept, item)
	}
	return kept
}

// dropsLibraryText reports whether a reset, which keeps the last message of the
// user and those of its turn, would drop text of a library.
func (e *engine) dropsLibraryText(visible []any, latest int, turn []any, actor string) bool {
	kept := map[object]bool{}
	for _, item := range turn {
		kept[obj(item)] = true
	}
	for i, item := range visible {
		if i == latest {
			if hasBakedContext(obj(item)) {
				return true
			}
		} else if !kept[obj(item)] && mayHoldLibraryText(item, actor, e.params.current) {
			return true
		}
	}
	return false
}

func withholdFor(reads []any, scope string, documents []string) []any {
	next := slices.Clone(reads)
	shared := false
	for i, item := range reads {
		read := obj(item)
		agent := js.AsString(read.Get("agentId"))
		shared = shared || agent == ""
		if agent == scope {
			ids := setOf(list(read.Get("documentIds")))
			ids.add(documents...)
			next[i] = read.With("documentIds", strs(ids.order))
		}
	}
	if scope == "" && !shared {
		next = append(next, js.Obj("documentIds", strs(documents)))
	}
	return next
}

// replayer is ContextReplayCoordinator.
type replayer struct {
	*engine
	input        object
	historyStart any
	sources      *sourceMap
	withheld     *set
	committed    object
	invocation   string
	session      string
	injectedOnly bool

	keys       []string
	candidates map[string]object
}

// Context of these providers belongs to the conversation: a change is sent as
// an update.
var sessionProviders = map[string]bool{
	"AgentAccountContextInjector": true, "WorkspaceContextInjector": true, "ToolDiscoveryProvider": true, "SkillContextProvider": true,
	"ToolSystemRoleProvider": true, "UserMemoryInjector": true, "KnowledgeInjector": true, "AgentDocumentContextInjector": true,
	"AgentDocumentMessageInjector": true, "AgentDocumentChangesInjector": true, "SkillChangesInjector": true, "SandboxChangesInjector": true,
	"ProjectContextInjector": true, "ActiveTopicDocumentContextInjector": true, "TaskManagerContextInjector": true, "GoalContextSyntheticInjector": true,
	"TodoInjector": true, "RuntimeAdditionalContextProvider": true, "PlanInjector": true, "AgentBuilderContextInjector": true,
	"AgentManagementContextInjector": true, "GroupAgentBuilderContextInjector": true, "GroupContextInjector": true, "ExpertiseContextInjector": true,
	"DiscordContextProvider": true,
}

// Context of these belongs to one user message.
var messageProviders = map[string]bool{
	"SelectedSkillInjector": true, "SelectedToolInjector": true, "DocumentReferenceContextInjector": true,
	"TopicReferenceContextInjector": true, "SkillImportRouteInjector": true,
}

func (r *replayer) add(key string, candidate object) {
	if r.candidates[key] == nil {
		r.keys = append(r.keys, key)
	}
	r.candidates[key] = candidate
}

func (r *replayer) start() error {
	if r.committed != nil && !sameValue(r.committed.Get("invocationId"), r.input.Get("invocationId")) {
		return errors.New("Context snapshot belongs to another invocation")
	}
	r.candidates = map[string]object{}
	if runtime := r.params.replayRuntime; runtime != nil {
		const key = "runtime_configuration"
		r.add(key, js.Obj("key", key, "sourceIds", []any{}, "messages", []any{js.Obj("id", key, "role", "user", "content", string(js.Stringify(runtime)))}))
	}
	return nil
}

func captured(content any) any {
	switch content := content.(type) {
	case string:
		return withoutSystemContext(content)
	case []any:
		if !slices.ContainsFunc(content, func(part any) bool {
			return obj(part).Get("type") == "text" && strings.Contains(js.AsString(obj(part).Get("text")), systemContextStart)
		}) {
			return content
		}
		next := slices.Clone(content)
		for i, part := range content {
			if part := obj(part); part.Get("type") == "text" {
				next[i] = part.With("text", withoutSystemContext(js.AsString(part.Get("text"))))
			}
		}
		return next
	}
	return content
}

func joinedText(content any) string {
	if s, ok := isString(content); ok {
		return s
	}
	parts := partsOfType(content, "text")
	for i, part := range parts {
		parts[i] = obj(part).Get("text")
	}
	return js.Join(parts, "\n")
}

func wireMessage(message object) object {
	wire := js.Obj("content", message.Get("content"), "role", message.Get("role"))
	copyTruthy(wire, message, "tool_calls", "tool_call_id", "name")
	return wire
}

// capture runs a provider and records what it added instead of keeping it.
func (r *replayer) capture(own stage) stage {
	isSession := sessionProviders[own.name]
	if !isSession && !messageProviders[own.name] {
		return own
	}
	return stage{own.name, func(s *state) (*state, error) {
		if r.committed != nil {
			return s, nil
		}
		// A message without an id gets one for the comparison.
		known := map[string]bool{}
		for _, message := range s.messages {
			known[js.AsString(obj(message).Get("id"))] = true
		}
		input := s.clone()
		before := map[string]object{}
		for i, item := range input.messages {
			message := obj(item)
			if role(message) == "user" {
				message = message.With("content", captured(message.Get("content")))
			}
			if !js.Truthy(message.Get("id")) {
				id := fmt.Sprintf("replay-input:%s:%d", r.invocation, i)
				for known[id] {
					id += ":"
				}
				known[id] = true
				message = message.With("id", id)
			}
			input.messages[i] = message
			before[text(message.Get("id"))] = message
		}
		result, err := own.run(input)
		if err != nil {
			return nil, err
		}
		var parts []object
		for _, item := range result.messages {
			message := obj(item)
			original := before[text(message.Get("id"))]
			if original == nil {
				parts = append(parts, wireMessage(message))
				continue
			}
			was, is := original.Get("content"), message.Get("content")
			if js.Nullish(was) || js.Nullish(is) {
				if was == nil && is == nil || js.IsUndefined(was) && js.IsUndefined(is) {
					continue
				}
				if !js.Nullish(was) {
					was = is
				}
				return nil, fmt.Errorf("Cannot read properties of %s (reading 'filter')", js.String(was))
			}
			initial, updated := joinedText(was), joinedText(is)
			if initial == updated {
				continue
			}
			at := strings.Index(updated, initial)
			if at < 0 {
				return nil, fmt.Errorf("Context provider %s replaced historical content", own.name)
			}
			if added := js.Trim(updated[:at] + updated[at+len(initial):]); added != "" {
				parts = append(parts, js.Obj("content", added, "role", "user"))
			}
		}
		key := own.name
		if !isSession {
			anchor := any(js.Undefined)
			if at := lastIndexOfRole(s.messages, "user"); at >= 0 {
				anchor = obj(s.messages[at]).Get("id")
			}
			key += ":" + text(anchor)
		}
		messages := make([]any, len(parts))
		for i, part := range parts {
			if part.Get("role") == "system" {
				part.Set("role", "user")
			}
			messages[i] = part.Set("id", fmt.Sprintf("%s:%d", key, i))
		}
		if isSession || len(messages) > 0 {
			r.add(key, js.Obj("key", key, "messages", messages, "sourceIds", strs(r.sources.ids[own.name])))
		}
		return &state{messages: s.messages, metadata: result.metadata}, nil
	}}
}

// comparable leaves out what differs between equal contexts, such as ids.
func comparable(messages []any) string {
	shapes := make([]any, len(messages))
	for i, item := range messages {
		message := obj(item)
		shape := js.Obj("content", message.Get("content"), "role", message.Get("role"))
		if calls, ok := js.AsArray(message.Get("tool_calls")); ok {
			functions := make([]any, len(calls))
			for j, call := range calls {
				functions[j] = obj(call).Get("function")
			}
			shape.Set("calls", functions)
		}
		shapes[i] = shape
	}
	return string(js.Stringify(shapes))
}

func (r *replayer) visibleChanges(snapshot object) []any {
	return filter(list(snapshot.Get("changes")), func(change object) bool {
		return !slices.ContainsFunc(list(change.Get("sourceIds")), func(source any) bool { return r.withheld.has[text(source)] })
	})
}

// materialize puts the recorded context of earlier requests and the changes of
// this one into the conversation.
func (r *replayer) materialize(s *state) *state {
	events := map[string][]any{}
	latest := map[string]object{}
	sources := newSet()
	var previous, baseline any
	for _, item := range s.messages {
		message := obj(item)
		snapshot := obj(obj(message.Get("metadata")).Get("contextReplay"))
		if snapshot == nil || snapshot.Get("version") != 1.0 || !sameValue(snapshot.Get("invocationId"), message.Get("id")) || snapshot.Get("sessionKey") != r.session {
			continue
		}
		changes := r.visibleChanges(snapshot)
		events[text(message.Get("id"))] = changes
		for _, change := range changes {
			latest[text(obj(change).Get("key"))] = obj(change)
		}
		sources.add(sourcesOfSnapshot(snapshot)...)
		previous = snapshot
		if system := snapshot.Get("system"); js.Truthy(system) {
			baseline = system
		}
	}
	system := []any{}
	for _, item := range s.messages {
		if message := obj(item); role(message) == "system" {
			system = append(system, wireMessage(message))
		}
	}
	// An edited system prompt starts over, or it would not count as one.
	switch committedSystem := r.committed.Get("system"); {
	case r.committed != nil && !js.Nullish(committedSystem):
		system, baseline = list(committedSystem), committedSystem
	case baseline != nil && (r.committed != nil || comparable(list(baseline)) == comparable(system)):
		system = list(baseline)
	default:
		baseline = nil
	}

	snapshot := r.committed
	var changes []any
	if snapshot != nil {
		changes = r.visibleChanges(snapshot)
	} else {
		for _, key := range r.keys {
			candidate := r.candidates[key]
			filled := r.fillPlaceholders(&state{messages: list(candidate.Get("messages")), metadata: s.metadata}).messages
			before := latest[key]
			if name, _, _ := strings.Cut(key, ":"); messageProviders[name] && before != nil || comparable(filled) == comparable(list(before.Get("messages"))) {
				continue
			}
			changes = append(changes, r.canonical(candidate.With("messages", filled), len(changes)))
		}
		for _, change := range changes {
			sources.add(setOf(list(obj(change).Get("sourceIds"))).order...)
		}
		sources.add(r.sources.all()...)
		snapshot = r.newSnapshot(changes, obj(previous), slices.DeleteFunc(sources.order, func(source string) bool { return r.withheld.has[source] }))
		if baseline == nil {
			snapshot.Set("system", system)
		}
		snapshot.Set("version", 1.0)
	}

	messages := slices.Clone(system)
	for _, item := range s.messages {
		message := obj(item)
		if role(message) == "system" {
			continue
		}
		for _, change := range events[text(message.Get("id"))] {
			messages = append(messages, renderChange(obj(change))...)
		}
		messages = append(messages, item)
	}
	for _, change := range changes {
		messages = append(messages, renderChange(obj(change))...)
	}
	metadata := s.metadata.Clone()
	metadata.Set("contextReplaySnapshot", snapshot)
	return &state{messages: messages, metadata: metadata}
}

func (r *replayer) newSnapshot(changes []any, previous object, sources []string) object {
	definitions := js.Obj()
	for _, tool := range r.manifestTools(r.params.manifests) {
		definitions.Set(text(obj(obj(tool).Get("function")).Get("name")), js.StableDigest(tool))
	}
	parent := any(js.Undefined)
	if previous != nil {
		parent = previous.Get("invocationId")
	}
	// Left out when a source may still come from the time when every document of
	// the agent was one.
	shownOnly := any(js.Undefined)
	if r.injectedOnly {
		shownOnly = true
	}
	return js.Obj("executionBinding", r.input.Get("executionBinding"), "toolDefinitions", definitions, "historyStartId", r.historyStart,
		"injectedSourcesOnly", shownOnly, "changes", append([]any{}, changes...), "invocationId", r.input.Get("invocationId"), "parentSnapshotId", parent,
		"sessionKey", r.session, "sourceIds", strs(sources))
}

// canonical gives the messages of a change ids that a retry repeats.
func (r *replayer) canonical(change object, event int) object {
	messages := slices.Clone(list(change.Get("messages")))
	calls := map[string]string{}
	for _, message := range messages {
		for i, call := range list(obj(message).Get("tool_calls")) {
			calls[text(obj(call).Get("id"))] = fmt.Sprintf("ctx_%s_%d_%d", r.invocation, event, i)
		}
	}
	for i, item := range messages {
		message := obj(item).With("id", fmt.Sprintf("context:%s:%d:%d", r.invocation, event, i))
		if own, ok := js.AsArray(message.Get("tool_calls")); ok {
			renamed := make([]any, len(own))
			for j, call := range own {
				renamed[j] = obj(call).With("id", calls[text(obj(call).Get("id"))])
			}
			message.Set("tool_calls", renamed)
		}
		if id, ok := calls[js.AsString(message.Get("tool_call_id"))]; ok {
			message.Set("tool_call_id", id)
		}
		messages[i] = message
	}
	return change.With("messages", messages)
}

func renderChange(change object) []any {
	source := escapeXMLAttr(change.Get("key"))
	messages := list(change.Get("messages"))
	if len(messages) == 0 {
		return []any{js.Obj("content", `<context_update source="`+source+`" cleared="true" />`, "role", "user")}
	}
	out := slices.Clone(messages)
	for i, item := range messages {
		if message := obj(item); role(message) == "user" {
			out[i] = message.With("content", "<runtime_context source=\""+source+"\">\n"+text(message.Get("content"))+"\n</runtime_context>")
		}
	}
	return out
}
