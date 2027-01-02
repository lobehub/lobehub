package engine

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// Abandon ends a turn that lost too many workers in a row, without running any
// of it. It returns false when the turn is not at that point, or when somebody
// holds it.
func (e *Engine) Abandon(ctx context.Context, id string) (bool, error) {
	claim, err := e.ledger.Take(ctx, id)
	if claim == nil || err != nil {
		return false, err
	}
	if claim.Crashes < state.MaxCrashes {
		return false, claim.Release(ctx, 0, false)
	}
	_ = e.newTurn(claim).live(ctx)
	return true, nil
}

// Lost ends a turn whose execution state is gone. The database says what is
// left of it. The turn is recorded again as one that lost all its workers, so
// that it ends like those, also when this process stops in between. It returns
// false when the turn has ended or has a state after all.
func (e *Engine) Lost(ctx context.Context, id string) (bool, error) {
	left, err := e.Store.Remains(ctx, id)
	if errors.Is(err, store.ErrGone) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if left.Over() || left.Epoch == 0 {
		return false, nil
	}
	scope := &agentruntimev1.TurnScope{
		UserId: left.UserID, WorkspaceId: left.WorkspaceID, TopicId: left.TopicID, ThreadId: left.ThreadID, GroupId: left.GroupID,
		ParentTurnId: left.ParentID, Generation: uint64(left.Generation), Trigger: left.Trigger,
	}
	if left.AgentID != nil {
		scope.AgentId = *left.AgentID
	}
	if left.ParentCall != "" {
		scope.ParentDispatchId = &left.ParentCall
	}
	if left.Sender != "" {
		scope.Visitor = &agentruntimev1.Visitor{UserId: left.Sender, ShareId: left.Share}
	}
	body, err := proto.Marshal(&agentruntimev1.StartRequest{TurnId: id, Scope: scope, Route: &agentruntimev1.ModelRoute{Provider: left.Provider, Model: left.Model}})
	if err != nil {
		return false, err
	}
	return e.ledger.Restore(ctx, id, Owner(scope), Group(scope), body, uint64(left.Epoch))
}

// Owner names the conversation of a turn.
func Owner(scope *agentruntimev1.TurnScope) string {
	owner, _ := json.Marshal([]string{scope.GetUserId(), scope.GetWorkspaceId(), scope.GetAgentId(), scope.GetTopicId(), scope.GetThreadId(), scope.GetVisitor().GetUserId()})
	return string(owner)
}

// Group names those who share the workers fairly.
func Group(scope *agentruntimev1.TurnScope) string {
	return orElse(scope.GetWorkspaceId(), scope.GetUserId())
}

// salvage reads from the database what the end of a lost turn needs.
func (t *turn) salvage(ctx context.Context) error {
	var left *store.Remains
	if err := t.insist(ctx, func(ctx context.Context) (err error) {
		left, err = t.Store.Remains(ctx, t.id)
		return err
	}); err != nil {
		return err
	}
	for into, text := range map[*object][]byte{&t.Usage: left.UsageDetail, &t.Cost: left.CostDetail} {
		if value, err := js.Parse(string(text)); err == nil {
			*into = obj(value)
		}
	}
	t.Progress, t.Steps, t.Approvals, t.Waited = left.Progress, int(left.Progress.Steps), left.Approvals, left.WaitingMs
	if left.Answer != "" {
		t.Parent = left.Answer
		t.put(js.Obj("id", left.Answer, "role", "assistant", "content", "", "createdAt", isoTime(time.UnixMilli(0))))
	}
	for _, id := range left.Open {
		t.closeRow(id, js.Obj(), false)
	}
	return nil
}
