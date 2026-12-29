package store

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// Unfinished is a turn that the database believes to be running or waiting.
type Unfinished struct {
	ID        string
	CreatedAt time.Time
	// Epoch is 0 when no worker had the turn yet.
	Epoch int64
}

// Unfinished lists the turns of a deployment with a status that were created
// before a time, a page after the given one.
func (s *Store) Unfinished(ctx context.Context, deployment, status string, before time.Time, after Unfinished, page int) ([]Unfinished, error) {
	rows, err := db.New(s.pool).UnfinishedOperations(ctx, db.UnfinishedOperationsParams{
		Deployment: deployment, Status: status, Before: before, AfterTime: after.CreatedAt, AfterID: after.ID, Page: int32(page),
	})
	out := make([]Unfinished, len(rows))
	for i, row := range rows {
		out[i] = Unfinished{row.ID, row.CreatedAt, row.Epoch}
	}
	return out, err
}

// Over returns those of the turns that have ended for the database, or whose
// conversation is gone.
func (s *Store) Over(ctx context.Context, ids []string) ([]string, error) {
	rows, err := db.New(s.pool).ReadStanding(ctx, ids)
	if err != nil {
		return nil, err
	}
	open := map[string]bool{}
	for _, row := range rows {
		open[row.ID] = row.TopicID != nil && unfinished(row.Status)
	}
	return slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return open[id] }), nil
}

// TracePath is where the finished trace of a turn is. It is empty without a
// trace, and also while the turn goes on or once its conversation is gone.
func (s *Store) TracePath(ctx context.Context, id string) (string, error) {
	rows, err := db.New(s.pool).ReadStanding(ctx, []string{id})
	if err != nil || len(rows) == 0 || rows[0].TopicID == nil || rows[0].TraceS3Key == nil || unfinished(rows[0].Status) {
		return "", err
	}
	return *rows[0].TraceS3Key, nil
}

// Remains is what the database knows about a turn without execution state.
type Remains struct {
	Turn
	Status, Trigger string
	Model, Provider string
	Generation      int64
	// ParentCall is the call of the parent that waits for this turn, or empty.
	ParentCall string
	// Sender is the person who talks to somebody else's agent, or empty.
	Sender string
	// Share is what gave the sender access, or empty.
	Share string
	Totals
	Approvals int32
	WaitingMs int64
	// Answer is the last one of the turn, Open are its calls without a result.
	Answer string
	Open   []string
}

// Over reports whether the turn has ended.
func (r *Remains) Over() bool { return !unfinished(r.Status) }

func (s *Store) Remains(ctx context.Context, id string) (*Remains, error) {
	q := db.New(s.pool)
	row, err := q.ReadRemains(ctx, id)
	if err != nil {
		return nil, missing(err)
	}
	if row.TopicID == nil {
		return nil, ErrGone
	}
	r := &Remains{
		Turn: Turn{
			ID: row.ID, UserID: row.UserID, WorkspaceID: row.WorkspaceID, AgentID: row.AgentID, TopicID: *row.TopicID,
			ThreadID: row.ThreadID, GroupID: row.ChatGroupID, ParentID: row.ParentOperationID, Epoch: row.Epoch,
		},
		Status: row.Status, Model: row.Model, Provider: row.Provider, Generation: row.Generation,
		ParentCall: row.ParentDispatchID, Share: row.ShareID,
		Totals: Totals{UsageDetail: json.RawMessage(row.Usage), CostDetail: json.RawMessage(row.Cost), Progress: Progress{
			Steps: row.StepCount, LLMCalls: row.LlmCalls, ToolCalls: row.ToolCalls, Cost: row.TotalCost,
			InputTokens: row.TotalInputTokens, OutputTokens: row.TotalOutputTokens, TotalTokens: row.TotalTokens,
		}},
		Approvals: row.HumanInterventions, WaitingMs: row.HumanWaitingTimeMs,
	}
	if row.SenderID != row.UserID {
		r.Sender = row.SenderID
	}
	if row.Trigger != nil {
		r.Trigger = *row.Trigger
	}
	// The stored sums include the children, which every write adds again.
	children, err := withChildren(ctx, q, r.Turn, Progress{})
	if err != nil {
		return nil, err
	}
	p := &r.Progress
	p.LLMCalls, p.ToolCalls = max(0, p.LLMCalls-children.LLMCalls), max(0, p.ToolCalls-children.ToolCalls)
	p.Cost = max(0, p.Cost-children.Cost)
	p.InputTokens, p.OutputTokens = max(0, p.InputTokens-children.InputTokens), max(0, p.OutputTokens-children.OutputTokens)
	p.TotalTokens = max(0, p.TotalTokens-children.TotalTokens)
	if r.Answer, err = q.LastAnswer(ctx, db.LastAnswerParams{TopicID: row.TopicID, OperationID: id}); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	r.Open, err = q.OpenCalls(ctx, db.OpenCallsParams{TopicID: row.TopicID, OperationID: id})
	return r, err
}
