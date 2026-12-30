package engine

import (
	"context"
	"strings"
	"sync"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// changed is what a run started after the agent changed would get: another
// prompt and model, and one other tool instead of the first one.
func changed() *agentruntimev1.Plan {
	return &agentruntimev1.Plan{
		MaterialsJson: `{"activatedStepTools":[{"activatedAtStep":0,"id":"more","source":"discovery"}],"input":{"systemRole":"Be loud."},
			"model":{"agent":{"chatConfig":{}},"facts":{"cards":[{"id":"m3","providerId":"p3","abilities":{"functionCall":true}}]}}}`,
		Toolset: &agentruntimev1.Toolset{
			Tools: []*agentruntimev1.Tool{{
				Identifier: "more", Source: "builtin", Executor: "server",
				ManifestJson: `{"identifier":"more","meta":{"title":"More"},"type":"builtin","api":[{"name":"look","description":"Looks","parameters":{"type":"object","properties":{}}}]}`,
			}},
			DefinitionsJson: `[]`,
		},
		Route:    &agentruntimev1.ModelRoute{Provider: "p3", Model: "m3", CardJson: `{"id":"m3","providerId":"p3","contextWindowTokens":100000}`},
		MaxSteps: 3,
	}
}

func approval(card string, next *agentruntimev1.Plan) *agentruntimev1.SignalRequest {
	return &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{
		Kind: "reject_continue", ToolMessageId: card, ResolutionId: "r", Plan: next, Approval: &agentruntimev1.Approval{Mode: "headless"},
	}}}
}

func choose(model string) *agentruntimev1.SignalRequest {
	return &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_SwitchModel{SwitchModel: &agentruntimev1.SwitchModel{
		Route:              &agentruntimev1.ModelRoute{Provider: "p2", Model: model},
		MaterialsPatchJson: `{"model":{"facts":{"cards":[{"id":"` + model + `","providerId":"p2","abilities":{"functionCall":true}}]}}}`,
	}}}
}

func toolNames(r *Request) (out []string) {
	for _, tool := range list(r.Payload.Get("tools")) {
		out = append(out, str(obj(obj(tool).Get("function")).Get("name")))
	}
	return out
}

// The previous engine started another run after a decision. That run read the
// agent again, and nothing of the first request was left but the conversation.
func TestADecisionBringsAnotherPlan(t *testing.T) {
	w := newWorld(t)
	started := make(chan struct{})
	w.replies = []reply{says("", `remove {}`), func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	r := w.request()
	r.Limits = &agentruntimev1.TurnLimits{MaxSteps: 9}
	w.start(r)
	_, kill := w.engine()
	card := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()[0]
	// The plan was made after this choice, and knows better.
	w.signal("s", choose("m2"))
	w.signal("d", approval(card, changed()))
	<-started
	kill()
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(1), "system: Be loud.\nuser: hi\nassistant:  +1\ntool: User reject this tool calling without reason")
	// So does the worker that takes over.
	w.equal(w.sent(2), w.sent(1))
	for _, sent := range w.requests[1:] {
		w.equal(sent.Route.GetModel(), "m3")
		w.equal(sent.Payload.Get("model"), "m3")
		w.equal(toolNames(sent), []string{"more____look"})
		w.equal(sent.Start.GetLimits().GetMaxSteps(), 3)
	}
	w.equal(js.ToString(w.requests[0].Payload.Get("model")), "m")
}

// Members of a group that answer side by side can wait for decisions at the same
// time. The one that goes on last reads what the others said meanwhile, where
// they began to say it. The instruction to it, which is not stored, is gone.
func TestWhatOthersSaidWhileATurnWaited(t *testing.T) {
	for name, begin := range map[string]func(*agentruntimev1.StartRequest) *agentruntimev1.StartRequest{
		"a member": instructed,
		"another":  func(r *agentruntimev1.StartRequest) *agentruntimev1.StartRequest { return r },
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			started := make(chan struct{})
			w.replies = []reply{says("", `remove {}`), func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
				close(started)
				<-ctx.Done()
				return nil, ctx.Err()
			}, says("done")}
			w.start(begin(w.request()))
			_, kill := w.engine()
			card := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()[0]
			next := changed()
			next.MaterialsJson = strings.Replace(next.MaterialsJson, `{`, `{"overheard":[
				{"after":"q","message":{"id":"b1","role":"assistant","content":"I am first."}},
				{"after":"b1","message":{"id":"c1","role":"assistant","content":"I am second."}},
				{"after":"q","message":{"id":"a1","role":"assistant","content":"known"}}],`, 1)
			w.signal("d", approval(card, next))
			<-started
			kill()
			w.engine()
			w.finished("done", "done")
			w.equal(w.sent(1), "system: Be loud.\nuser: hi\nassistant: I am first.\nassistant: I am second.\nassistant:  +1\ntool: User reject this tool calling without reason")
			w.equal(w.sent(2), w.sent(1))
		})
	}
}

func TestAModelChosenAfterTheDecisionCounts(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `remove {}`), says("done")}
	w.start(w.request())
	leave, _ := w.engine()
	card := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()[0]
	w.until("a waiting turn", func() bool { return len(w.shown) > 0 && w.shown[len(w.shown)-1].Kind == "left" })
	leave()
	// Both are there before anybody reads them.
	w.signal("d", approval(card, changed()))
	w.signal("s", choose("m2"))
	w.engine()
	w.finished("done", "done")
	w.equal(w.requests[1].Route.GetModel(), "m2")
	w.equal(w.sent(1), "system: Be loud.\nuser: hi\nassistant:  +1\ntool: User reject this tool calling without reason")
}

// LobeHub built the first request for the model of the start.
func TestAModelChosenBeforeTheFirstRequest(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	r := w.request()
	r.Context.FirstMessagesJson = `[{"role":"system","content":"for m"},{"role":"user","content":"hi for m"}]`
	w.start(r)
	w.signal("s", choose("m2"))
	w.engine()
	w.finished("done", "done")
	w.equal(w.requests[0].Route.GetModel(), "m2")
	w.equal(w.sent(0), "system: Be brief.\nuser: hi")
}

// LobeHub built the first request before the access was taken away.
func TestAccessRevokedBeforeTheFirstRequest(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	r := w.request()
	first := `[{"role":"system","content":"Be brief."},{"role":"user","content":"hi secret"}]`
	r.Context.FirstMessagesJson = first
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`,
		`"input":{"contextReplay":{"actorId":"u","sourceIdsByProvider":{"KnowledgeInjector":["file:gone"]}},`, 1)
	w.revoked = []string{"file:gone"}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(strings.Contains(w.sent(0), "secret"), false)
}

// A model that is offered no tools still has none after its worker is gone.
func TestAModelWithoutTools(t *testing.T) {
	none := func() *agentruntimev1.SignalRequest {
		next := choose("m2")
		next.GetSwitchModel().DefinitionsJson = "[]"
		return next
	}
	t.Run("in use", func(t *testing.T) {
		w := newWorld(t)
		started := make(chan struct{})
		w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
			close(started)
			<-ctx.Done()
			return nil, ctx.Err()
		}, says("done")}
		w.start(w.request())
		w.signal("s", none())
		_, kill := w.engine()
		<-started
		kill()
		w.engine()
		w.finished("done", "done")
		w.equal(w.requests[1].Route.GetModel(), "m2")
		w.equal(toolNames(w.requests[0]), []string{})
		w.equal(toolNames(w.requests[1]), []string{})
	})
	t.Run("chosen for the next request", func(t *testing.T) {
		w := newWorld(t)
		started := make(chan struct{})
		var once sync.Once
		w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
			w.signal("s", none())
			return says("", `read {}`)(ctx, r)
		}, says("done")}
		w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
			first := false
			once.Do(func() { first = true })
			if first {
				close(started)
				<-ctx.Done()
				return ctx.Err()
			}
			return gives("x")(ctx, r, receive)
		}
		w.start(w.request())
		_, kill := w.engine()
		<-started
		kill()
		w.engine()
		w.finished("done", "done")
		w.equal(w.requests[1].Route.GetModel(), "m2")
		w.equal(toolNames(w.requests[1]), []string{})
	})
}
