package store

import (
	"context"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// Snapshots is what the context snapshots of a conversation say about its
// documents.
type Snapshots struct {
	// Answers are the messages that the snapshots to shorten belong to.
	Answers []string
	// Bindings are the documents that these list and that no snapshot shows, by
	// the ids of their bindings.
	Bindings []string
	// Shown are the ids of documents, files and bindings that a snapshot shows.
	Shown []string
}

// UnusedDocuments returns which of these bindings no request can have shown. It
// is false when that cannot be told. It follows `narrowLegacyDocumentSources`.
func (s *Store) UnusedDocuments(ctx context.Context, by Reader, in Snapshots) (unused []string, known bool, err error) {
	err = s.readSources(ctx, "unused documents", func() error {
		unused, known, err = s.unusedDocuments(ctx, by, in)
		return err
	})
	return unused, known, err
}

func (s *Store) unusedDocuments(ctx context.Context, by Reader, in Snapshots) ([]string, bool, error) {
	q := db.New(s.pool)
	answers, err := q.ReadTopicsOfAnswers(ctx, in.Answers)
	if err != nil {
		return nil, false, err
	}
	topics := map[string]bool{}
	for _, answer := range answers {
		if answer.TopicID == nil {
			return nil, false, nil
		}
		topics[*answer.TopicID] = true
	}
	if len(answers) < len(in.Answers) || len(topics) == 0 {
		// Without a topic for each, there is no telling what else their conversation
		// contained.
		return nil, false, nil
	}
	within := keysOf(topics)
	conversation, err := q.ReadConversation(ctx, within)
	if err != nil {
		return nil, false, err
	}
	named, err := q.ReadNamedDocuments(ctx, within)
	if err != nil {
		return nil, false, err
	}
	agents := conversation.Agents
	if by.AgentID != "" {
		agents = append(agents, by.AgentID)
	}
	shown := setOf(append(named, in.Shown...))
	_, bindings := partition(in.Bindings, func(id string) bool { return shown[strings.ToLower(id)] })
	if len(agents) == 0 || len(bindings) == 0 {
		return nil, true, nil
	}
	// An old document can have an ID like that of a binding.
	documents := keysOf(shown)
	files, _ := partition(documents, func(id string) bool { return strings.HasPrefix(id, "file_") })
	// The documents of a visitor are no others here, as in LobeHub Server.
	unused, err := q.ReadUnseenBindings(ctx, db.ReadUnseenBindingsParams{
		Bindings: bindings, Agents: agents, Since: conversation.StartedAt, Shown: documents, Files: files, UserID: by.UserID, WorkspaceID: by.workspace(),
	})
	return unused, err == nil, err
}

func keysOf(ids map[string]bool) []string {
	out := make([]string, 0, len(ids))
	for id := range ids {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}
