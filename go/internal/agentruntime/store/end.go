package store

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// Totals describe everything the turn did itself. The details are the
// counters of the runtime, which readers add up per operation.
type Totals struct {
	Progress
	UsageDetail  json.RawMessage
	CostDetail   json.RawMessage
	Interruption json.RawMessage
	TraceS3Key   string
}

// Park sets the operation waiting. Its rows were written before.
func (s *Store) Park(ctx context.Context, t Turn, status string, at time.Time, totals Totals) error {
	if !parked(status) {
		return refuse(notSupported, "not a waiting status")
	}
	var e encoder
	p := db.ParkOperationParams{
		ID: t.ID, Status: status, ProcessingTimeMs: elapsed(t.StartedAt, at),
		StepCount: &totals.Steps, Usage: e.json(totals.UsageDetail), Cost: e.json(totals.CostDetail),
		Interruption: e.json(totals.Interruption), TraceS3Key: opt(totals.TraceS3Key),
	}
	if e.err != nil {
		return e.err
	}
	return s.write(ctx, t, withTopic, func(q *db.Queries) error {
		sum, err := withChildren(ctx, q, t, totals.Progress)
		if err != nil {
			return err
		}
		p.LlmCalls, p.ToolCalls, p.TotalCost = &sum.LLMCalls, &sum.ToolCalls, &sum.Cost
		p.TotalInputTokens, p.TotalOutputTokens, p.TotalTokens = &sum.InputTokens, &sum.OutputTokens, &sum.TotalTokens
		if err := q.ParkOperation(ctx, p); err != nil {
			return err
		}
		return refreshTopicUsage(ctx, q, t)
	})
}

// End is the single commit that finishes a turn.
type End struct {
	Totals
	CommitID         string
	Status           string
	CompletionReason string
	FinishReason     string
	Error            json.RawMessage
	Model            string
	Provider         string
	ForceFinish      bool
	Approvals        int32
	WaitingMs        int64
	At               time.Time
	// Answer is the last change to the answer, when it was not saved yet.
	Answer *Answer
	// Refused are calls the turn declined without running them.
	Refused []NewTool
	// Closed are open tool messages that will not get a result anymore.
	Closed []ToolOutcome
	// TailID is the message the next turn continues from.
	TailID string
	// ThreadError is what the card of an isolated run shows.
	ThreadError json.RawMessage
	// bare is set when nothing but the end itself is stored, see Bare.
	bare bool
}

// errorCode is an error type that says nothing but which one it is.
var errorCode = regexp.MustCompile(`^\w{1,64}$`)

// Bare is the same end without anything the database could refuse: no usage, no
// texts. It still lets go of the conversation.
func (e End) Bare() End {
	bare := End{
		CommitID: e.CommitID, Status: e.Status, CompletionReason: e.CompletionReason, FinishReason: e.FinishReason,
		At: e.At, TailID: e.TailID, bare: true,
	}
	bare.TraceS3Key = e.TraceS3Key // Whoever looks into it needs the trace, and we chose the path.
	if len(e.Error) > 0 {
		var known struct {
			Type any `json:"type"`
		}
		_ = json.Unmarshal(e.Error, &known)
		kind, _ := known.Type.(string)
		if !errorCode.MatchString(kind) {
			kind = "AgentRuntimeError"
		}
		bare.Error, _ = json.Marshal(map[string]string{"type": kind, "message": "The details of this error could not be stored."})
		bare.ThreadError = bare.Error
	}
	return bare
}

// Finish commits the end of the turn and releases the topic. Repeating a commit
// that already landed succeeds. When the conversation is gone the operation ends
// without it, and the error is ErrGone only if that is gone as well. It returns
// the history revision the branch has now, or 0 when the turn does not hold it.
func (s *Store) Finish(ctx context.Context, t Turn, end End) (rev int64, err error) {
	rev, err = s.finish(ctx, t, end, withTopic)
	if errors.Is(err, ErrGone) {
		rev, err = s.finish(ctx, t, end, rowsOnly)
	}
	var ended *EndedError
	if errors.As(err, &ended) && end.CommitID != "" && ended.CommitID == end.CommitID {
		return ended.HistoryRev, nil
	}
	return rev, err
}

func (s *Store) finish(ctx context.Context, t Turn, end End, sc scope) (rev int64, err error) {
	var e encoder
	waited := int32(min(end.WaitingMs, math.MaxInt32))
	p := db.FinishOperationParams{
		ID: t.ID, Status: end.Status, CompletionReason: &end.CompletionReason, CompletedAt: &end.At,
		StepCount: &end.Steps, HumanInterventions: &end.Approvals, HumanWaitingTimeMs: &waited,
		ProcessingTimeMs: elapsed(t.StartedAt, end.At), Usage: e.json(end.UsageDetail), Cost: e.json(end.CostDetail),
		Error: e.json(end.Error), Interruption: e.json(end.Interruption), Model: opt(end.Model),
		Provider: opt(end.Provider), TraceS3Key: opt(end.TraceS3Key),
	}
	if end.ForceFinish {
		p.ForceFinish = &end.ForceFinish
	}
	var answer db.SaveAnswerParams
	if end.Answer != nil {
		if answer, err = answerParams(t, *end.Answer); err != nil {
			return 0, err
		}
	}
	rows, err := toolRows(end.Refused)
	if err != nil {
		return 0, err
	}
	if e.err != nil {
		return 0, e.err
	}
	if sc == rowsOnly {
		end.Answer, end.Closed = nil, nil
	}
	err = s.write(ctx, t, sc, func(q *db.Queries) error {
		if end.Answer != nil {
			// The user may have deleted the answer. The turn still has to end.
			if err := saveAnswer(ctx, q, t, *end.Answer, answer); err != nil && !errors.Is(err, ErrGone) {
				return err
			}
			if err := openTools(ctx, q, t, end.Answer.ID, rows); err != nil {
				return err
			}
		}
		for _, c := range end.Closed {
			if err := closeTool(ctx, q, t, c); err != nil {
				return err
			}
		}
		if !end.bare {
			sum, err := withChildren(ctx, q, t, end.Progress)
			if err != nil {
				return err
			}
			p.LlmCalls, p.ToolCalls, p.TotalCost = &sum.LLMCalls, &sum.ToolCalls, &sum.Cost
			p.TotalInputTokens, p.TotalOutputTokens, p.TotalTokens = &sum.InputTokens, &sum.OutputTokens, &sum.TotalTokens
		}
		commit := map[string]any{"commitId": end.CommitID, "finishReason": end.FinishReason}
		if sc == withTopic {
			if rev, err = nextRevision(ctx, q, t); err != nil {
				return err
			}
			if rev > 0 {
				// A repeated commit has to report the same one.
				commit["committedRev"] = rev
			}
		}
		encoded, err := json.Marshal(commit)
		if err != nil {
			return err
		}
		if p.TurnMetadata, err = cleanJSON(encoded); err != nil {
			return err
		}
		if end.bare {
			err = q.EndOperation(ctx, db.EndOperationParams{
				ID: p.ID, Status: p.Status, CompletionReason: p.CompletionReason, CompletedAt: p.CompletedAt, Error: p.Error, TraceS3Key: p.TraceS3Key, TurnMetadata: p.TurnMetadata,
			})
		} else {
			err = q.FinishOperation(ctx, p)
		}
		if err != nil || sc == rowsOnly {
			return err
		}
		return release(ctx, q, t, end, rev)
	})
	if err != nil {
		return 0, err
	}
	return rev, nil
}

// nextRevision is what the history of the branch becomes when the turn lets go
// of it, or 0 when it does not hold it.
func nextRevision(ctx context.Context, q *db.Queries, t Turn) (int64, error) {
	var held int64
	var err error
	if t.ThreadID != nil {
		held, err = q.HeldThreadRevision(ctx, db.HeldThreadRevisionParams{ID: *t.ThreadID, OperationID: t.ID})
	} else {
		held, err = q.HeldTopicRevision(ctx, db.HeldTopicRevisionParams{ID: t.TopicID, OperationID: t.ID})
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	return held + 1, err
}

func closeTool(ctx context.Context, q *db.Queries, t Turn, c ToolOutcome) error {
	var e encoder
	content := clean(c.Content)
	message := db.SaveToolMessageParams{ID: c.ID, TopicID: &t.TopicID, Content: &content, Metadata: e.object(c.Metadata)}
	plugin := db.SaveToolPluginParams{ID: c.ID, State: e.json(c.State), ReplaceState: c.ReplaceState, Error: e.json(c.Error), Intervention: e.json(c.Intervention)}
	if e.err != nil {
		return e.err
	}
	n, err := q.SaveToolMessage(ctx, message)
	if err != nil || n == 0 {
		return err
	}
	return q.SaveToolPlugin(ctx, plugin)
}

func release(ctx context.Context, q *db.Queries, t Turn, end End, rev int64) error {
	if t.ThreadID != nil {
		if err := q.ReleaseThreadBranch(ctx, db.ReleaseThreadBranchParams{ID: *t.ThreadID, OperationID: t.ID, HistoryRev: rev, TailMessageID: opt(end.TailID)}); err != nil {
			return err
		}
		if err := settleThread(ctx, q, t, end); err != nil || end.bare {
			return err
		}
		return refreshTopicUsage(ctx, q, t)
	}
	status := "active"
	if end.Status == "done" {
		status = "unread"
	}
	if end.bare {
		return q.ReleaseTopic(ctx, db.ReleaseTopicParams{ID: t.TopicID, OperationID: t.ID, Status: status, HistoryRev: rev, TailMessageID: opt(end.TailID)})
	}
	usage, err := readTopicUsage(ctx, q, t)
	if err != nil {
		return err
	}
	return q.SettleTopic(ctx, db.SettleTopicParams{
		ID: t.TopicID, OperationID: t.ID, Status: status, HistoryRev: rev, TailMessageID: opt(end.TailID), Usage: usage.Usage, Cost: usage.Cost, TotalCost: usage.TotalCost,
		TotalInputTokens: usage.TotalInputTokens, TotalOutputTokens: usage.TotalOutputTokens, TotalTokens: usage.TotalTokens,
	})
}

// The baseline is what earlier runs of a thread used before it was claimed.
type threadRun struct {
	StartedAt string `json:"startedAt"`
	Baseline  struct {
		Cost      *float64 `json:"totalCost"`
		LLMCalls  *float64 `json:"totalLlmCalls"`
		Tokens    *float64 `json:"totalTokens"`
		ToolCalls *float64 `json:"totalToolCalls"`
	} `json:"runUsageBaseline"`
}

func settleThread(ctx context.Context, q *db.Queries, t Turn, end End) error {
	raw, err := q.ReadThreadRun(ctx, db.ReadThreadRunParams{ID: *t.ThreadID, OperationID: t.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var run threadRun
	if err := json.Unmarshal(raw, &run); err != nil && !end.bare {
		return refuse(invalidJSON, "unexpected record of a run in a thread")
	}
	total := func(earlier *float64, own float64) float64 {
		if earlier == nil {
			return own
		}
		return *earlier + own
	}
	calls := total(run.Baseline.LLMCalls, float64(end.LLMCalls))
	fields := map[string]any{
		"completedAt":    isoTime(end.At),
		"operationId":    t.ID,
		"totalCost":      total(run.Baseline.Cost, end.Cost),
		"totalLlmCalls":  calls,
		"totalSteps":     calls,
		"totalTokens":    total(run.Baseline.Tokens, float64(end.TotalTokens)),
		"totalToolCalls": total(run.Baseline.ToolCalls, float64(end.ToolCalls)),
	}
	if end.bare {
		fields = map[string]any{"completedAt": fields["completedAt"], "operationId": t.ID}
	} else if started, err := time.Parse(time.RFC3339, run.StartedAt); err == nil {
		fields["duration"] = end.At.Sub(started).Milliseconds()
	}
	if len(end.ThreadError) > 0 {
		fields["error"] = end.ThreadError
	}
	encoded, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	if encoded, err = cleanJSON(encoded); err != nil {
		return err
	}
	status := map[string]string{"error": "failed", "interrupted": "cancel", "abandoned": "failed"}[end.Status]
	if status == "" {
		status = "completed"
	}
	return q.SettleThread(ctx, db.SettleThreadParams{ID: *t.ThreadID, Status: &status, Fields: encoded})
}

// withChildren adds what sub-agents spent. The sum is read again on every
// write, because this row is written each time the turn waits and ends.
func withChildren(ctx context.Context, q *db.Queries, t Turn, own Progress) (Progress, error) {
	c, err := q.SumChildUsage(ctx, &t.ID)
	if err != nil {
		return own, err
	}
	own.LLMCalls += int32(c.LlmCalls)
	own.ToolCalls += int32(c.ToolCalls)
	own.Cost += c.TotalCost
	own.InputTokens += c.TotalInputTokens
	own.OutputTokens += c.TotalOutputTokens
	own.TotalTokens += c.TotalTokens
	return own, nil
}

func elapsed(from, to time.Time) *int32 {
	ms := int32(max(0, min(to.Sub(from).Milliseconds(), math.MaxInt32)))
	return &ms
}

func isoTime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }
