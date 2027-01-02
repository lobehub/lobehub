package engine

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// early is a request to make room for a message that needs its own turn.
type early struct {
	Entry string `json:"entry"`
	Seq   uint64 `json:"seq"`
	// Last is when it was asked again, for a message behind it.
	Last uint64 `json:"last"`
}

// join takes messages that were sent while the turn ran into the conversation,
// or ends the turn when the first one needs a turn of its own. It reports
// whether a message joined. Then the turn went on as next says, and is saved.
func (t *turn) join(ctx context.Context, next func()) (bool, error) {
	for {
		batch, err := t.joining(ctx)
		if err != nil || len(batch) == 0 {
			return false, err
		}
		if err = t.adopt(ctx, batch, next); !errors.Is(err, state.ErrWithdrawn) {
			return true, err
		}
	}
}

// adopt makes one message of the batch and saves it. When somebody withdrew a
// part of it meanwhile, it fails with ledger.ErrWithdrawn and changes nothing.
func (t *turn) adopt(ctx context.Context, batch []*agentruntimev1.Steer, next func()) error {
	parent, err := t.place(ctx)
	if err != nil {
		return err
	}
	kept, talk, memory, writes, told := t.turnState, t.talk, t.memory, slices.Clone(t.writes), len(t.told)
	change := t.change
	change.Set, change.Events, change.Delete = maps.Clone(change.Set), slices.Clip(change.Events), slices.Clip(change.Delete)

	message, row := t.joined(batch, parent)
	t.put(row)
	t.reread()
	t.write(write{Users: []store.UserMessage{message}})
	for _, steer := range batch {
		t.change.Adopt = append(t.change.Adopt, steer.GetId())
	}
	t.Parent, t.Guard = message.ID, agentruntime.ResetLimits(t.Guard)
	cause := t.cause("user_input", js.Obj("parentMessageId", message.ID))
	next()
	err = t.save(ctx, false, cause)
	if errors.Is(err, state.ErrWithdrawn) {
		t.turnState, t.talk, t.memory, t.writes, t.told, t.change = kept, talk, memory, writes, t.told[:told], change
	}
	return err
}

// joining chooses the messages that join now as one.
func (t *turn) joining(ctx context.Context) ([]*agentruntimev1.Steer, error) {
	if t.Idle != nil {
		t.Idle(t.id, nil)
	}
	if err := t.hear(ctx); err != nil {
		return nil, err
	}
	if t.Stop != nil {
		return nil, ErrStopped
	}
	received, err := t.steers(ctx)
	if err != nil {
		return nil, err
	}
	if t.End == nil && !t.hasNews(received) {
		return nil, nil
	}
	var batch []*agentruntimev1.Steer
	author := ""
	for _, one := range received {
		if t.Early != nil && one.Seq > t.Early.Seq {
			break
		}
		signal := &agentruntimev1.SignalRequest{}
		if err = proto.Unmarshal(one.Body, signal); err != nil {
			return nil, err
		}
		steer := signal.GetSteer()
		metadata, err := parseObject(steer.GetMetadataJson(), "metadata of a message")
		if err != nil {
			return nil, err
		}
		from := senderOf(metadata)
		if len(batch) > 0 && from != author {
			break
		}
		author, batch = from, append(batch, steer)
	}
	if len(batch) == 0 {
		if t.Early != nil {
			t.end(end{Status: "done", Reason: "done", FinishReason: "queued_message_interrupt"})
		}
		return nil, nil
	}
	return batch, t.mayGoOn(ctx)
}

// hasNews reports whether a message came since the last decision. The previous
// engine started another run for a decision, which left alone what waited for
// the one before until there was something new.
func (t *turn) hasNews(received []state.Received) bool {
	return t.Early != nil && t.Early.Last > t.Decided ||
		slices.ContainsFunc(received, func(one state.Received) bool { return one.Seq > t.Decided })
}

// steers are the messages nobody took in or withdrew yet.
func (t *turn) steers(ctx context.Context) (out []state.Received, err error) {
	err = t.insist(ctx, func(ctx context.Context) error {
		out, err = t.claim.Steers(ctx)
		return err
	})
	return out, err
}

// senderOf names who a message is from: the person, an agent, or an outside
// service such as a webhook. Messages of two senders never become one.
func senderOf(metadata object) string {
	if origin := obj(metadata.Get("externalOrigin")); origin != nil {
		return strings.Join([]string{"external", js.AsString(origin.Get("provider")), js.AsString(origin.Get("resourceId"))}, "|")
	}
	agent := obj(metadata.Get("agentSender"))
	if agent == nil {
		return ""
	}
	return strings.Join([]string{js.AsString(agent.Get("agentId")), js.AsString(agent.Get("topicId")), js.AsString(agent.Get("threadId"))}, "|")
}

func (t *turn) joined(batch []*agentruntimev1.Steer, parent string) (store.UserMessage, object) {
	batch = slices.Clone(batch)
	slices.SortStableFunc(batch, func(a, b *agentruntimev1.Steer) int { return int(a.GetSentAtMs() - b.GetSentAtMs()) })
	last := batch[len(batch)-1]
	metadata, _ := parseObject(last.GetMetadataJson(), "metadata of a message")
	metadata.Set("sentAt", sentAt(last.GetSentAtMs(), last.GetTimeZone())).Set("steer", true).Set("steerOperationId", t.id)
	content, ids, queued := []string{}, []any{t.id, "steer"}, []any{}
	for _, steer := range batch {
		content = append(content, steer.GetText())
		ids = append(ids, steer.GetId())
		own, _ := parseObject(steer.GetMetadataJson(), "metadata of a message")
		queued = append(queued, list(obj(own.Get("turnLink")).Get("queuedEntryIds"))...)
	}
	if link := obj(metadata.Get("turnLink")); link != nil && len(queued) > 0 {
		link.Set("queuedEntryIds", queued)
	}
	message := store.UserMessage{
		ID: t.rowID(Row{Role: "user", ID: messageID(ids...)}), ParentID: parent, Content: strings.Join(content, "\n\n"), Metadata: rawOf(metadata), CreatedAt: t.Now(),
	}
	created := t.nowText()
	row := js.Obj("id", message.ID, "role", "user", "content", message.Content, "parentId", message.ParentID, "createdAt", created,
		"updatedAt", created, "agentId", t.plan.start.GetScope().GetAgentId(), "metadata", metadata)
	if len(batch) == 1 {
		// Rich text describes one message, never several that became one.
		if editor, _ := parseObject(last.GetEditorDataJson(), "rich text of a message"); editor.Len() > 0 {
			message.Editor = rawOf(editor)
			row.Set("editorData", editor)
		}
	}
	return message, row
}

// head is the last row of the turn that a message of the user can follow, which
// is no result of a tool. Results belong to the answer that made the calls.
func (t *turn) head() string {
	id := t.Parent
	for row := t.rowOf(id); row != nil && row.Get("role") == "tool" && str(row.Get("parentId")) != ""; row = t.rowOf(id) {
		id = str(row.Get("parentId"))
	}
	return id
}

// sentAt is when a message was sent, on the clock of its sender.
func sentAt(millis int64, zone string) object {
	place, ok := js.Zone(zone)
	if !ok {
		place, zone = time.UTC, "UTC"
	}
	return js.Obj("time", time.UnixMilli(millis).In(place).Format("2006-01-02T15:04:05-07:00"), "timezone", zone)
}
