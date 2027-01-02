package engine

import (
	"context"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// replayed is what earlier requests of the conversation added to the context.
type replayed struct {
	// others are the snapshots by answer.
	others object
	// input is the `contextReplay` of the request being built.
	input object
	// denied are the sources that cost a snapshot everything it had.
	denied []string
}

// replay reads the snapshots of a conversation. What the turn may no longer
// read is taken out of them.
func (t *turn) replay(ctx context.Context, messages []any) (*replayed, error) {
	scope := t.plan.start.GetScope()
	ids := append(contextengine.ReplayMessageIDs(messages), t.Answer)
	// The snapshots this turn read or wrote do not change.
	missing := slices.DeleteFunc(slices.Clone(ids), func(id string) bool { _, known := t.snapshots[id]; return known })
	if len(missing) > 0 {
		var found map[string]object
		err := t.insist(ctx, func(ctx context.Context) (err error) {
			found, err = t.Snapshots.Load(ctx, scope.GetUserId(), missing)
			return err
		})
		if err != nil {
			return nil, err
		}
		if t.snapshots == nil {
			t.snapshots = map[string]object{}
		}
		for _, id := range missing {
			snapshot := found[id]
			// The host also gives the ones stored here whose sources it shortened,
			// unless it left them to the engine.
			replaces := snapshot == nil || !t.plan.start.GetContext().GetFresh() && !js.Truthy(snapshot.Get("injectedSourcesOnly"))
			if text := t.plan.start.GetContext().GetSnapshotsJson()[id]; text != "" && replaces {
				given, err := parseObject(text, "context snapshot")
				if err != nil {
					return nil, err
				}
				if snapshot != nil && t.trial == nil {
					// The next turn does it otherwise.
					if err := t.Snapshots.Replace(ctx, scope.GetUserId(), id, given); err != nil {
						t.log.Warn("a shortened context snapshot could not be stored", "error", err)
					}
				}
				snapshot = given
			}
			t.snapshots[id] = snapshot
		}
		if err := t.shorten(ctx, ids, missing); err != nil {
			return nil, err
		}
	}
	var sources []string
	seen := map[string]bool{}
	for _, id := range ids {
		for _, source := range list(t.snapshots[id].Get("sourceIds")) {
			if name := str(source); !seen[name] {
				seen[name] = true
				sources = append(sources, name)
			}
		}
	}
	denied := map[any]bool{}
	if len(sources) > 0 {
		revoked, err := t.revoked(ctx, sources)
		if err != nil {
			return nil, err
		}
		// A snapshot stays whole when only a deleted library is gone. Whether the
		// conversation can hold its text decides what happens to it.
		deleted, err := t.deletedSources(ctx, revoked)
		if err != nil {
			return nil, err
		}
		for _, source := range revoked {
			denied[source] = !slices.Contains(deleted, source)
		}
	}
	out := &replayed{others: js.Obj()}
	for _, source := range sources {
		if denied[source] && !contextengine.IsWithholdable(source) {
			out.denied = append(out.denied, source)
		}
	}
	for _, id := range ids {
		if snapshot := t.snapshots[id]; snapshot != nil {
			out.others.Set(id, withoutSources(snapshot, denied))
		}
	}
	own := obj(t.plan.input().Get("contextReplay"))
	out.input = own.Clone().Assign(js.Obj("invocationId", t.Answer, "committedSnapshot", out.others.Get(t.Answer)))
	// The language is told apart from the variables, but is one of them.
	if told, variables := obj(own.Get("runtimeContext")), obj(t.plan.input().Get("additionalVariables")); told.Has("replyLanguage") && variables.Has("language") {
		out.input.Set("runtimeContext", told.With("replyLanguage", variables.Get("language")))
	}
	if binding := obj(obj(out.others.Get(t.Answer)).Get("executionBinding")); binding != nil {
		out.input.Set("executionBinding", binding)
	}
	return out, nil
}

// mostDocuments is how many documents a snapshot may list before it is worth
// finding out which of them it need not.
const mostDocuments = 200

// shorten takes the documents that no request can have shown out of snapshots
// from when each document of the agent was a source. Losing one of them would
// cost the whole history. The host does so with what it reads itself, which is
// not what is stored here when the first request is left to the engine.
func (t *turn) shorten(ctx context.Context, ids, loaded []string) error {
	isLong := func(id string) bool {
		snapshot := t.snapshots[id]
		if snapshot == nil || js.Truthy(snapshot.Get("injectedSourcesOnly")) {
			return false
		}
		documents := 0
		for _, source := range list(snapshot.Get("sourceIds")) {
			if strings.HasPrefix(str(source), "document:") {
				documents++
			}
		}
		return documents > mostDocuments
	}
	if t.trial != nil || !t.plan.start.GetContext().GetFresh() || !slices.ContainsFunc(loaded, isLong) {
		return nil
	}
	state, err := t.askNewer(ctx, "find_unused_document_sources", js.Obj("ids", anys(ids)))
	if err != nil {
		return err
	}
	unused, known := js.AsArray(state.Get("unused"))
	if !known {
		return nil
	}
	used := func(sources any) []any {
		return slices.DeleteFunc(slices.Clone(list(sources)), func(source any) bool { return slices.Contains(unused, source) })
	}
	for _, id := range ids {
		snapshot := t.snapshots[id]
		if snapshot == nil || js.Truthy(snapshot.Get("injectedSourcesOnly")) {
			continue
		}
		changes := []any{}
		for _, change := range list(snapshot.Get("changes")) {
			changes = append(changes, obj(change).With("sourceIds", used(obj(change).Get("sourceIds"))))
		}
		short := snapshot.With("changes", changes, "injectedSourcesOnly", true, "sourceIds", used(snapshot.Get("sourceIds")))
		t.snapshots[id] = short
		// One that is not stored here stays away.
		if err := t.Snapshots.Replace(ctx, t.plan.start.GetScope().GetUserId(), id, short); err != nil {
			t.log.Warn("a shortened context snapshot could not be stored", "error", err)
		}
	}
	return nil
}

// logReset says why the model does not see the earlier conversation. The
// request often succeeds with less, so nothing else tells. Sources are only
// named by their kind.
func (t *turn) logReset(reset *contextengine.HistoryReset, denied []string) {
	kinds := map[string]int{}
	revoked := slices.Concat(reset.RevokedSourceIDs, denied)
	slices.Sort(revoked)
	for _, source := range slices.Compact(revoked) {
		kind, name, named := strings.Cut(source, ":")
		switch {
		case !named:
			kind = "(unknown)"
		case name == "":
			kind += ":(empty)"
		default:
			kind += ":"
		}
		kinds[kind]++
	}
	scope := t.plan.start.GetScope()
	t.log.Warn("context replay invalidated", "event", "history_reset", "agentId", scope.GetAgentId(), "topicId", scope.GetTopicId(),
		"invalidatedSnapshots", reset.InvalidatedSnapshots, "keptMessages", reset.KeptMessages, "requested", reset.Requested,
		"sources", kinds, "totalMessages", reset.TotalMessages)
}

// withoutSources removes what a snapshot took from the denied sources. When
// that cannot be told apart, the snapshot loses everything.
func withoutSources(snapshot object, denied map[any]bool) object {
	blocked, whole := false, false
	for _, source := range list(snapshot.Get("sourceIds")) {
		if denied[source] {
			blocked = true
			whole = whole || !contextengine.IsWithholdable(str(source))
		}
	}
	switch {
	case whole:
		return snapshot.With("changes", []any{}, "system", js.Undefined, "sourceIds", []any{}, "invalidated", true)
	case !blocked:
		return snapshot
	}
	kept := []any{}
	for _, change := range list(snapshot.Get("changes")) {
		if !slices.ContainsFunc(list(obj(change).Get("sourceIds")), func(source any) bool { return denied[source] }) {
			kept = append(kept, change)
		}
	}
	return snapshot.With("changes", kept)
}

// commitReplay records what the request adds before it is sent. When the
// answer has a snapshot already, the request is built again from that one.
func (t *turn) commitReplay(ctx context.Context, input object, env contextengine.Env, built contextengine.Output) (contextengine.Output, error) {
	if built.Snapshot == nil {
		return built, nil
	}
	own := built.Snapshot.With("createdBy", t.plan.start.GetScope().GetUserId())
	var winner object
	err := t.insist(ctx, func(ctx context.Context) (err error) {
		winner, err = t.Snapshots.Commit(ctx, t.plan.start.GetScope().GetUserId(), t.Answer, own)
		return err
	})
	if err != nil {
		return built, err
	}
	t.snapshots[t.Answer] = winner
	if js.StableDigest(winner.Without("createdBy")) == js.StableDigest(own.Without("createdBy")) {
		return built, nil
	}
	replay := obj(input.Get("contextReplay")).With("committedSnapshot", winner)
	again, err := contextengine.Build(ctx, input.With("contextReplay", replay), env)
	if err != nil {
		return built, buildFailed(ctx, err)
	}
	return again, nil
}

// readsRevoked reports whether rows hold something the turn may no longer
// read, which a summary would carry on.
func (t *turn) readsRevoked(ctx context.Context, rows []any) (bool, error) {
	var sources []string
	for _, id := range contextengine.ReplayMessageIDs(rows) {
		for _, source := range list(t.snapshots[id].Get("sourceIds")) {
			if !contextengine.IsWithholdable(str(source)) {
				sources = append(sources, str(source))
			}
		}
	}
	sources = append(sources, contextengine.SourcesOf(rows)...)
	slices.Sort(sources)
	sources = slices.DeleteFunc(slices.Compact(sources), func(source string) bool { return strings.TrimSpace(source) == "" })
	if len(sources) == 0 {
		return false, nil
	}
	revoked, err := t.revoked(ctx, sources)
	if err != nil || len(revoked) == 0 {
		return false, err
	}
	gone, err := contextengine.OnlyLibrariesGone(ctx, t.plan.input(), rows, revoked, t.deletedSources)
	return !gone, err
}
