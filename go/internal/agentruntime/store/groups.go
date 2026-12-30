package store

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// pendingSummary is the content of a group whose summary is not written yet.
const pendingSummary = "..."

// Group is a summary that takes the place of older messages. The messages
// stay, and belong to the group.
type Group struct {
	ID         string
	MessageIDs []string
	// SourceIDs are earlier summaries this one takes over.
	SourceIDs []string
	// Details is the whole creation record. Metadata is the part readers get
	// with the summary.
	Details  json.RawMessage
	Metadata json.RawMessage
}

// Summary is one that is there already, with some of the messages it covers.
type Summary struct {
	ID, Content string
	Metadata    json.RawMessage
	MessageIDs  []string
	// Pending means that it is not written yet.
	Pending bool
}

// Summaries are those that messages with these IDs belong to.
func (s *Store) Summaries(ctx context.Context, t Turn, ids []string) ([]Summary, error) {
	rows, err := db.New(s.pool).ReadSummaries(ctx, db.ReadSummariesParams{TopicID: &t.TopicID, Ids: ids})
	if err != nil {
		return nil, err
	}
	out := make([]Summary, len(rows))
	for i, r := range rows {
		out[i] = Summary{ID: r.ID, Metadata: r.Metadata, MessageIDs: r.MessageIds, Pending: r.Content == nil || *r.Content == pendingSummary}
		if r.Content != nil {
			out[i].Content = *r.Content
		}
	}
	return out, nil
}

// OpenGroup reserves the messages before the summary is requested, so that the
// page shows what is being compressed.
func (s *Store) OpenGroup(ctx context.Context, t Turn, g Group) error {
	var e encoder
	details, metadata := string(e.json(g.Details)), e.json(g.Metadata)
	if e.err != nil {
		return e.err
	}
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		if err := lockGroups(ctx, q, t, g.SourceIDs); err != nil {
			return err
		}
		members, err := q.LockMembers(ctx, db.LockMembersParams{TopicID: &t.TopicID, ThreadID: t.ThreadID, Ids: g.MessageIDs, GroupIds: g.SourceIDs})
		if err != nil {
			return err
		}
		// The group sits in the conversation where its newest member does.
		var newest time.Time
		found := 0
		for _, m := range members {
			if m.CreatedAt.After(newest) {
				newest = m.CreatedAt
			}
			if !slices.Contains(g.MessageIDs, m.ID) {
				continue
			}
			found++
			if m.MessageGroupID != nil && *m.MessageGroupID != g.ID {
				return fmt.Errorf("%w: message %s is already summarized", ErrGone, m.ID)
			}
		}
		if found != len(g.MessageIDs) || newest.IsZero() {
			return fmt.Errorf("%w: messages to summarize", ErrGone)
		}
		content := pendingSummary
		if err := q.OpenGroup(ctx, db.OpenGroupParams{
			ID: g.ID, TopicID: &t.TopicID, UserID: t.UserID, WorkspaceID: t.WorkspaceID, Content: &content,
			Description: opt(details), Metadata: metadata, CreatedAt: newest,
		}); err != nil {
			return err
		}
		return q.JoinGroup(ctx, db.JoinGroupParams{GroupID: g.ID, Ids: g.MessageIDs})
	})
}

func lockGroups(ctx context.Context, q *db.Queries, t Turn, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	held, err := q.LockGroups(ctx, db.LockGroupsParams{Ids: ids, TopicID: &t.TopicID})
	if err == nil && len(held) != len(ids) {
		err = fmt.Errorf("%w: summary", ErrGone)
	}
	return err
}

// FinishGroup stores the summary and takes over the earlier ones. Their
// messages move first, because deleting a group deletes its members.
func (s *Store) FinishGroup(ctx context.Context, t Turn, id, summary string, sources []string) error {
	summary = clean(summary)
	if strings.TrimSpace(summary) == "" {
		return refuse(invalidValue, "summary is empty")
	}
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		held, err := q.LockGroups(ctx, db.LockGroupsParams{Ids: append([]string{id}, sources...), TopicID: &t.TopicID})
		if err != nil {
			return err
		}
		if !slices.Contains(held, id) {
			return fmt.Errorf("%w: summary %s", ErrGone, id)
		}
		if _, err := q.SaveGroup(ctx, db.SaveGroupParams{ID: id, Content: &summary}); err != nil {
			return err
		}
		if len(sources) == 0 {
			return nil
		}
		if err := q.MoveMembers(ctx, db.MoveMembersParams{TopicID: &t.TopicID, GroupID: id, SourceIds: sources}); err != nil {
			return err
		}
		return q.DeleteGroups(ctx, db.DeleteGroupsParams{Ids: sources, TopicID: &t.TopicID})
	})
}

// DropGroup returns the messages of a summary that failed.
func (s *Store) DropGroup(ctx context.Context, t Turn, id string) error {
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		if err := q.LeaveGroup(ctx, id); err != nil {
			return err
		}
		return q.DeleteGroups(ctx, db.DeleteGroupsParams{Ids: []string{id}, TopicID: &t.TopicID})
	})
}
