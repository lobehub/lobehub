package engine

import (
	"cmp"
	"context"
	"errors"
	"regexp"
	"strings"
	"sync"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// InternalTool names the calls in which the host does things for the engine
// itself. A connector can have that name too: only Internal tells them apart.
const InternalTool = "lobehub-internal"

const imageTime = 2 * time.Minute

// askHost makes an internal call. The host may need further facts of the run.
func (t *turn) askHost(ctx context.Context, api string, arguments object, limit time.Duration, facts ...object) (object, error) {
	request := t.internal(api, facts...)
	request.DispatchId, request.ArgumentsJson, request.DeadlineMs = t.NewID(), string(js.Stringify(arguments)), t.millis()+limit.Milliseconds()
	o := t.send(ctx, t.Host, request, limit, replyTime)
	switch {
	case ctx.Err() != nil:
		return nil, ctx.Err()
	case o.result == nil && o.err != nil:
		return nil, o.err
	}
	return answered(api, o.result)
}

// internal is a call of the engine to the host, without its arguments.
func (t *turn) internal(api string, facts ...object) *agentruntimev1.ExecuteToolRequest {
	step := js.Obj("mode", "single", "model", t.model().ID, "provider", t.model().Provider)
	for _, more := range facts {
		step.Assign(more)
	}
	return &agentruntimev1.ExecuteToolRequest{
		TurnId: t.id, Scope: t.plan.start.GetScope(), StepIndex: uint32(max(0, t.Step-1)),
		AssistantMessageId: t.Answer, Identifier: InternalTool, Internal: true, ApiName: api, Epoch: t.claim.Epoch,
		RuntimeJson: string(js.Stringify(js.Obj(
			"run", js.Coalesce(t.plan.materials.Get("toolRun"), js.Undefined),
			"step", step,
		))),
	}
}

func answered(api string, result *agentruntimev1.ToolResult) (object, error) {
	if !result.GetSuccess() {
		return nil, connect.NewError(connect.CodeUnavailable, &internalError{api, result.GetContent()})
	}
	return parseObject(result.GetStateJson(), api)
}

type internalError struct{ api, content string }

func (e *internalError) Error() string { return e.api + " failed: " + e.content }

// question repeats an internal call until a host answers it. A stop ends the
// wait. Whatever else arrives is heard afterwards, since it could change what
// the turn is in the middle of.
func (t *turn) question(ctx context.Context, ask func(context.Context) error) error {
	asking, done := t.claim.UntilStopped(ctx)
	defer done()
	began, limit := t.millis(), time.Duration(0)
	switch {
	case t.Stop != nil:
		// It only finishes what it had. That is not worth a long wait.
		limit = mostAway
	case !relays(t.plan.route) && (t.BrokenOff > 0 || t.AwaySince > 0):
		// A request to the model gateway of the host is about to go again, and
		// waits no longer than this.
		limit = t.Outage
		if t.AwaySince > 0 {
			limit = max(limit-time.Duration(began-t.AwaySince)*time.Millisecond, mostAway)
		}
	}
	if limit > 0 {
		within, cancel := context.WithTimeout(asking, limit)
		defer cancel()
		asking = within
	}
	err := t.insist(asking, ask)
	switch {
	case err == nil || ctx.Err() != nil || asking.Err() == nil:
		return err
	case t.Stop != nil || !errors.Is(asking.Err(), context.DeadlineExceeded):
		return ErrStopped
	}
	if t.AwaySince == 0 {
		t.AwaySince = began
	}
	return &failure{gatewayAway().Detail}
}

// place is what a message of the user that joins now follows: the last one of
// the branch the user looks at, which need not be the one of the turn. Only
// LobeHub knows how it shows a conversation.
func (t *turn) place(ctx context.Context) (string, error) {
	if t.trial != nil {
		return t.head(), nil
	}
	state, err := t.askNewer(ctx, "anchor_user_message", js.Obj())
	if err != nil {
		return "", err
	}
	return orElse(str(state.Get("parentId")), t.head()), nil
}

// askNewer asks what not every host in use knows. The answer is nil then.
func (t *turn) askNewer(ctx context.Context, api string, arguments object) (state object, err error) {
	var refused *internalError
	err = t.question(ctx, func(ctx context.Context) (err error) {
		state, err = t.askHost(ctx, api, arguments, 25*time.Second)
		if errors.As(err, &refused) {
			// Only a host from before this question answers it like a tool.
			return nil
		}
		return err
	})
	if err != nil && !refusedForGood(err) {
		return nil, err
	}
	if err != nil || refused != nil {
		t.log.Warn("the host does not know a question", "api", api, "error", cmp.Or(err, error(refused)))
		return nil, nil
	}
	return state, nil
}

var dataImage = regexp.MustCompile(`^data:([^;,]*)[^,]*,`)

// keepImages stores the images of a reply as files of the user. An image that
// cannot be stored stays in the answer.
func (t *turn) keepImages(ctx context.Context, c *modelruntime.Completion) {
	if c == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, imageTime)
	defer cancel()
	var all sync.WaitGroup
	for _, parts := range [][]modelruntime.Part{c.ContentParts, c.ReasoningParts} {
		for i := range parts {
			head := dataImage.FindStringSubmatch(parts[i].Image)
			if head == nil {
				continue
			}
			all.Go(func() {
				state, err := t.askHost(ctx, "save_generated_image", js.Obj("data", strings.TrimPrefix(parts[i].Image, head[0]), "mimeType", head[1]), imageTime)
				if url := str(state.Get("url")); err == nil && url != "" {
					parts[i].Image = url
				} else {
					t.log.Warn("generated image could not be stored", "error", err)
				}
			})
		}
	}
	all.Wait()
}
