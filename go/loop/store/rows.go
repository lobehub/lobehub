package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/lobehub/lobehub/go/loop/store/db"
)

// FirstAnswer is the content of the empty answer that LobeHub writes before a
// turn starts. Later answers start out empty.
const FirstAnswer = "..."

// Progress is what the turn itself has used so far.
type Progress struct {
	Steps        int32
	LLMCalls     int32
	ToolCalls    int32
	Cost         float64
	InputTokens  int64
	OutputTokens int64
	TotalTokens  int64
}

// NewAnswer is the row the next model request streams into.
type NewAnswer struct {
	ID       string
	ParentID string
	Model    string
	Provider string
	Metadata json.RawMessage
}

// Answer is the outcome of one model request. A nil field keeps the stored
// value, except Error, which always follows this write.
type Answer struct {
	ID        string
	Content   *string
	Tools     json.RawMessage
	Reasoning json.RawMessage
	Search    json.RawMessage
	Usage     json.RawMessage
	Error     json.RawMessage
	Metadata  json.RawMessage
	Model     string
	Provider  string
	Files     []string
}

// NewTool is a tool message, opened before the tool starts. A refused call
// carries its explanation as content from the beginning.
type NewTool struct {
	ID           string          `json:"id"`
	CallID       string          `json:"tool_call_id"`
	Identifier   string          `json:"identifier"`
	APIName      string          `json:"api_name"`
	Arguments    string          `json:"arguments"`
	Type         string          `json:"type"`
	Content      string          `json:"content"`
	Metadata     json.RawMessage `json:"metadata,omitempty"`
	Intervention json.RawMessage `json:"intervention,omitempty"`
	State        json.RawMessage `json:"state,omitempty"`
	Error        json.RawMessage `json:"error,omitempty"`
	Position     int             `json:"position"`
	// AgentID is set when another agent answers, as a member of a group does.
	AgentID string `json:"agent_id,omitempty"`
}

// ToolOutcome is the final result of a tool message, or a decision about it.
type ToolOutcome struct {
	ID       string
	Content  string
	Metadata json.RawMessage
	State    json.RawMessage
	// ReplaceState drops what the tool stored while it ran.
	ReplaceState bool
	Error        json.RawMessage
	Intervention json.RawMessage
	Files        []string
	// GivenUp closes a call without a result. A card that the server closed
	// before keeps what it says.
	GivenUp bool
}

// UserMessage is an instruction added while the turn runs.
type UserMessage struct {
	ID        string
	ParentID  string
	Content   string
	Metadata  json.RawMessage
	Editor    json.RawMessage
	Files     []string
	CreatedAt time.Time
}

func opt(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func object(raw json.RawMessage) ([]byte, error) {
	out, err := cleanJSON(raw)
	if err == nil && out == nil {
		out = []byte("{}")
	}
	return out, err
}

// JSON columns share one error path: none of them may reach the database broken.
type encoder struct{ err error }

func (e *encoder) json(raw json.RawMessage) []byte {
	out, err := cleanJSON(raw)
	if err != nil && e.err == nil {
		e.err = fmt.Errorf("invalid JSON column: %w", err)
	}
	return out
}

func (e *encoder) object(raw json.RawMessage) []byte {
	if out := e.json(raw); out != nil {
		return out
	}
	return []byte("{}")
}

// OpenAnswer adds the empty answer that the page shows while the model works.
func (s *Store) OpenAnswer(ctx context.Context, t Turn, a NewAnswer) error {
	var e encoder
	meta := e.object(a.Metadata)
	if e.err != nil {
		return e.err
	}
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		return openAnswer(ctx, q, t, a, meta)
	})
}

func openAnswer(ctx context.Context, q *db.Queries, t Turn, a NewAnswer, meta []byte) error {
	content := ""
	return q.OpenAnswer(ctx, db.OpenAnswerParams{
		ID: a.ID, Content: &content, ParentID: opt(a.ParentID), UserID: t.UserID,
		WorkspaceID: t.WorkspaceID, AgentID: t.AgentID, GroupID: t.GroupID, TopicID: &t.TopicID,
		ThreadID: t.ThreadID, Model: opt(a.Model), Provider: opt(a.Provider), Metadata: meta,
	})
}

// SaveAnswer writes a finished answer and the refused calls that came with it.
// With progress it also saves that and refreshes the usage of the topic. Leave
// it out when Park, Finish or another answer follows, which do the same.
func (s *Store) SaveAnswer(ctx context.Context, t Turn, a Answer, p *Progress, refused []NewTool) error {
	params, err := answerParams(t, a)
	if err != nil {
		return err
	}
	rows, err := toolRows(refused)
	if err != nil {
		return err
	}
	return s.write(ctx, t, withTopic, func(q *db.Queries) error {
		if err := saveAnswer(ctx, q, t, a, params); err != nil {
			return err
		}
		if err := openTools(ctx, q, t, a.ID, rows); err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		if err := saveProgress(ctx, q, t, *p); err != nil {
			return err
		}
		return refreshTopicUsage(ctx, q, t)
	})
}

func answerParams(t Turn, a Answer) (db.SaveAnswerParams, error) {
	var e encoder
	p := db.SaveAnswerParams{
		ID: a.ID, TopicID: &t.TopicID, Tools: e.json(a.Tools), Reasoning: e.json(a.Reasoning),
		Search: e.json(a.Search), Usage: e.json(a.Usage), Error: e.json(a.Error),
		Metadata: e.object(a.Metadata), Model: opt(a.Model), Provider: opt(a.Provider),
	}
	if a.Content != nil {
		content := clean(*a.Content)
		p.Content = &content
	}
	return p, e.err
}

func saveAnswer(ctx context.Context, q *db.Queries, t Turn, a Answer, p db.SaveAnswerParams) error {
	n, err := q.SaveAnswer(ctx, p)
	if err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("%w: answer %s", ErrGone, a.ID)
	}
	return attach(ctx, q, t, a.ID, a.Files)
}

func attach(ctx context.Context, q *db.Queries, t Turn, id string, files []string) error {
	if len(files) == 0 {
		return nil
	}
	if err := q.AttachFiles(ctx, db.AttachFilesParams{MessageID: id, UserID: t.UserID, WorkspaceID: t.WorkspaceID, FileIds: files}); err != nil {
		return err
	}
	return q.BindFiles(ctx, db.BindFilesParams{MessageID: &id, UserID: t.UserID, FileIds: files})
}

func saveProgress(ctx context.Context, q *db.Queries, t Turn, p Progress) error {
	return q.SaveProgress(ctx, db.SaveProgressParams{
		ID: t.ID, StepCount: &p.Steps, LlmCalls: &p.LLMCalls, ToolCalls: &p.ToolCalls, TotalCost: &p.Cost,
		TotalInputTokens: &p.InputTokens, TotalOutputTokens: &p.OutputTokens, TotalTokens: &p.TotalTokens,
	})
}

// A model can name a tool with a whole document. The columns are indexed, so
// LobeHub cuts both names to this many UTF-16 units.
const maxToolName = 255

func clampName(s string) string {
	units := 0
	for i, r := range s {
		if r > 0xffff {
			units++
		}
		if units++; units > maxToolName {
			return s[:i]
		}
	}
	return s
}

func toolRows(tools []NewTool) ([]byte, error) {
	if len(tools) == 0 {
		return nil, nil
	}
	var e encoder
	rows := make([]NewTool, len(tools))
	for i, r := range tools {
		r.Position = i
		r.Identifier, r.APIName = clampName(clean(r.Identifier)), clampName(clean(r.APIName))
		r.Arguments, r.Content, r.CallID = clean(r.Arguments), clean(r.Content), clean(r.CallID)
		r.Metadata = e.object(r.Metadata)
		r.Intervention, r.State, r.Error = e.json(r.Intervention), e.json(r.State), e.json(r.Error)
		if r.Type == "" {
			r.Type = "default"
		}
		rows[i] = r
	}
	if e.err != nil {
		return nil, e.err
	}
	return json.Marshal(rows)
}

func openTools(ctx context.Context, q *db.Queries, t Turn, parent string, rows []byte) error {
	if rows == nil {
		return nil
	}
	if err := q.OpenToolMessages(ctx, db.OpenToolMessagesParams{
		ParentID: opt(parent), UserID: t.UserID, WorkspaceID: t.WorkspaceID, AgentID: t.AgentID,
		GroupID: t.GroupID, TopicID: &t.TopicID, ThreadID: t.ThreadID, Rows: rows,
	}); err != nil {
		return err
	}
	return q.OpenToolPlugins(ctx, db.OpenToolPluginsParams{UserID: t.UserID, WorkspaceID: t.WorkspaceID, Rows: rows})
}

// OpenTools adds the tool messages of one answer, or further ones below a tool
// message.
func (s *Store) OpenTools(ctx context.Context, t Turn, parent string, tools []NewTool) error {
	rows, err := toolRows(tools)
	if err != nil || rows == nil {
		return err
	}
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error { return openTools(ctx, q, t, parent, rows) })
}

// FinishTool stores a tool result and, when there is a next request, opens its
// answer in the same transaction.
func (s *Store) FinishTool(ctx context.Context, t Turn, r ToolOutcome, p Progress, next *NewAnswer) error {
	var e encoder
	content := clean(r.Content)
	message := db.SaveToolMessageParams{ID: r.ID, TopicID: &t.TopicID, Content: &content, Metadata: e.object(r.Metadata)}
	plugin := db.SaveToolPluginParams{
		ID: r.ID, State: e.json(r.State), ReplaceState: r.ReplaceState, Error: e.json(r.Error),
		Intervention: e.json(r.Intervention),
	}
	var meta []byte
	if next != nil {
		meta = e.object(next.Metadata)
	}
	if e.err != nil {
		return e.err
	}
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		if r.GivenUp {
			// Whoever closes a card holds its message first.
			if err := q.LockMessage(ctx, r.ID); err != nil {
				return err
			}
			if aborted, err := q.ToolIsAborted(ctx, r.ID); err != nil {
				return err
			} else if aborted {
				return saveProgress(ctx, q, t, p)
			}
		}
		n, err := q.SaveToolMessage(ctx, message)
		if err != nil {
			return err
		}
		// A user may delete the card while its tool runs. The result has no
		// place to go then, and the turn goes on without it.
		if n > 0 {
			if err := q.SaveToolPlugin(ctx, plugin); err != nil {
				return err
			}
			if err := attach(ctx, q, t, r.ID, r.Files); err != nil {
				return err
			}
		}
		if next != nil {
			if err := openAnswer(ctx, q, t, *next, meta); err != nil {
				return err
			}
		}
		return saveProgress(ctx, q, t, p)
	})
}

// AddUserMessages writes instructions the turn takes in while it runs.
func (s *Store) AddUserMessages(ctx context.Context, t Turn, messages []UserMessage) error {
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		for _, m := range messages {
			meta, err := object(m.Metadata)
			if err != nil {
				return err
			}
			editor, err := cleanJSON(m.Editor)
			if err != nil {
				return err
			}
			content := clean(m.Content)
			if err := q.OpenUserMessage(ctx, db.OpenUserMessageParams{
				ID: m.ID, Content: &content, ParentID: opt(m.ParentID), UserID: t.UserID, WorkspaceID: t.WorkspaceID,
				AgentID: t.AgentID, GroupID: t.GroupID, TopicID: &t.TopicID, ThreadID: t.ThreadID,
				Metadata: meta, EditorData: editor, CreatedAt: m.CreatedAt,
			}); err != nil {
				return err
			}
			if err := attach(ctx, q, t, m.ID, m.Files); err != nil {
				return err
			}
		}
		return nil
	})
}

// DropAnswer removes an answer nothing was written to.
func (s *Store) DropAnswer(ctx context.Context, t Turn, id string) error {
	return s.write(ctx, t, rowsOnly, func(q *db.Queries) error {
		return q.DeleteEmptyAnswer(ctx, id)
	})
}
