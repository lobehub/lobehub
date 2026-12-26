package engine

import (
	"context"
	"regexp"
	"strings"
	"sync"
	"time"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/agent/js"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
	"github.com/lobehub/lobehub/go/loop/provider"
)

// InternalTool is the name under which the host does things for the engine
// itself. Models cannot call it.
const InternalTool = "lobehub-internal"

const imageTime = 2 * time.Minute

// askHost makes an internal call. The host may need further facts of the run.
func (t *turn) askHost(ctx context.Context, api string, arguments object, limit time.Duration, facts ...object) (object, error) {
	step := js.Obj("mode", "single", "model", t.model().ID, "provider", t.model().Provider)
	for _, more := range facts {
		step.Assign(more)
	}
	o := t.send(ctx, t.Host, &loopv1.ExecuteToolRequest{
		DispatchId: t.NewID(), TurnId: t.id, Scope: t.plan.start.GetScope(), StepIndex: uint32(max(0, t.Step-1)),
		AssistantMessageId: t.Answer, Identifier: InternalTool, ApiName: api, ArgumentsJson: string(js.Stringify(arguments)),
		DeadlineMs: t.millis() + limit.Milliseconds(), Epoch: t.claim.Epoch,
		RuntimeJson: string(js.Stringify(js.Obj(
			"run", js.Coalesce(t.plan.materials.Get("toolRun"), js.Undefined),
			"step", step,
		))),
	}, replyTime)
	switch {
	case ctx.Err() != nil:
		return nil, ctx.Err()
	case o.result == nil && o.err != nil:
		return nil, o.err
	case !o.result.GetSuccess():
		return nil, connect.NewError(connect.CodeUnavailable, &internalError{api, o.result.GetContent()})
	}
	return parseObject(o.result.GetStateJson(), api)
}

type internalError struct{ api, content string }

func (e *internalError) Error() string { return e.api + " failed: " + e.content }

// revoked returns the sources that the turn may no longer read.
func (t *turn) revoked(ctx context.Context, sources []string) (out []string, err error) {
	if len(sources) == 0 || t.trial != nil {
		// A trial sends nothing, and the host knows no such turn yet.
		return nil, nil
	}
	var state object
	err = t.insist(ctx, func(ctx context.Context) (err error) {
		state, err = t.askHost(ctx, "check_context_sources", js.Obj("ids", anys(sources)), 25*time.Second)
		return err
	})
	for _, id := range list(state.Get("revoked")) {
		out = append(out, str(id))
	}
	t.withdrawn = t.withdrawn || len(out) > 0
	return out, err
}

var dataImage = regexp.MustCompile(`^data:([^;,]*)[^,]*,`)

// keepImages stores the images of a reply as files of the user. An image that
// cannot be stored stays in the answer.
func (t *turn) keepImages(ctx context.Context, c *provider.Completion) {
	if c == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, imageTime)
	defer cancel()
	var all sync.WaitGroup
	for _, parts := range [][]provider.Part{c.ContentParts, c.ReasoningParts} {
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
