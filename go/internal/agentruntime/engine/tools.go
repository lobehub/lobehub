package engine

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/conversationflow"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	defaultToolTime = 120 * time.Second
	leastToolTime   = time.Second
	mostToolTime    = 800 * time.Second
	// replyTime is how long a call may take to report after its deadline.
	replyTime = 15 * time.Second
	// ReconnectTime is how much longer a call may take to report when it waits
	// for its device to come back.
	ReconnectTime = 45 * time.Second
	// wakeTime is how long LobeHub Server may take to wake a managed device.
	wakeTime = 40 * time.Second
	// drainTime is how long a leaving worker waits for the calls it made.
	drainTime = 10 * time.Minute
	// outageTime is how long a host may be out of reach while it runs a call.
	outageTime = 10 * time.Minute

	// UnknownOutcome is the text of a call whose result never arrived.
	UnknownOutcome = "The connection to the tool was lost before its result arrived. Its outcome is unknown. Do not repeat the tool automatically."
)

// run is one call of a step.
type run struct {
	place
	// Status is empty before the call was made, then sent, waiting or done.
	Status  string `json:"status,omitempty"`
	Attempt int    `json:"attempt"`
	// Lost counts the attempts whose outcome nobody knows. They leave a call its
	// tries for a tool that is busy.
	Lost int `json:"lost,omitempty"`
	// Deadline ends the attempt.
	Deadline int64 `json:"deadline,omitempty"`

	// Reason says what a waiting call waits for: child, input, remote or
	// client. Continuation and Answer go back to the host.
	Reason       string `json:"reason,omitempty"`
	Continuation []byte `json:"continuation,omitempty"`
	Answer       string `json:"answer,omitempty"`
	NextCheck    int64  `json:"nextCheck,omitempty"`
	// Held is set while the host keeps the call open for an answer. The call
	// then ends like one that never waited.
	Held bool `json:"held,omitempty"`
	// News is set when a call on its way was told to look again.
	News bool `json:"news,omitempty"`
	// Anchors are further rows of the call, such as members of a group.
	Anchors map[string]bool `json:"anchors,omitempty"`

	// Order counts the results of the step in the order they arrived.
	Order   int     `json:"order,omitempty"`
	Millis  float64 `json:"millis,omitempty"`
	Cost    float64 `json:"cost,omitempty"`
	Success bool    `json:"success,omitempty"`
	// Refused is set when a policy or a person kept the call or its result
	// back, which says nothing about the call. Error is what else went wrong.
	Refused bool    `json:"refused,omitempty"`
	Error   rawText `json:"error,omitempty"`
}

// rawText can end in the middle of a character, which the encoder of Go would
// replace.
type rawText string

func (e rawText) MarshalJSON() ([]byte, error) { return js.Stringify(string(e)), nil }

func (e *rawText) UnmarshalJSON(data []byte) error {
	value, err := js.Parse(string(data))
	*e = rawText(js.AsString(value))
	return err
}

const (
	sent    = "sent"
	waits   = "waiting"
	settled = "done"
)

// tries is how often the tool itself was tried.
func (r *run) tries() int { return r.Attempt - r.Lost }

// HostTime is how much longer LobeHub Server may take for a call on a device. It
// finds out that a managed one is asleep when the call and the time to come back
// are over. Then it wakes the device, which gets the call with all its time.
func HostTime(limit time.Duration) time.Duration {
	return ReconnectTime + wakeTime + limit + ReconnectTime
}

// outcome is what a call reported.
type outcome struct {
	at, attempt int
	result      *agentruntimev1.ToolResult
	deferred    *agentruntimev1.Deferred
	err         error
}

// runCalls carries out the calls of a step. It reports whether some of them
// wait for something outside.
func (t *turn) runCalls(ctx context.Context, s *step) (waiting bool, err error) {
	t.openStep(toolStep)
	if s.Runs == nil {
		t.openRows(s)
	}
	if err = t.useResults(ctx, s); err != nil {
		return false, err
	}
	work, cancel := context.WithCancel(ctx)
	defer cancel()
	devices, stopDevices := context.WithCancelCause(work)
	defer stopDevices(nil)
	var (
		lanes    = t.lanes(s)
		outcomes = make(chan outcome, len(s.Runs)*(2*agentruntime.MaxToolRetries+2))
		busy     = map[int]bool{}
		draining = t.draining
		patience <-chan time.Time
		seen     agentruntime.Discoveries
		// told is set once Idle knows what the turn waits for.
		told = false
	)
	for {
		if err = t.startCalls(ctx, s, lanes, busy, &seen, func(i int, request *agentruntimev1.ExecuteToolRequest) {
			busy[i] = true
			attempt, limit := s.Runs[i].Attempt, t.toolTime(obj(s.Calls[i]))
			on, within, late := Tools(t.Host), work, replyTime
			if t.executor(obj(s.Calls[i])) == "device" {
				on, within, late = t.Device, devices, replyTime+HostTime(limit)
			}
			go func() {
				o := t.send(within, on, request, limit, late)
				o.at, o.attempt = i, attempt
				outcomes <- o
			}()
		}); err != nil && !errors.Is(err, errChanged) {
			if errors.Is(err, ErrStopped) {
				stopDevices(ErrStopped)
				t.cancelled(s)
			}
			return false, err
		} else if err != nil {
			continue
		}
		if len(busy) == 0 {
			if t.leaving() && slices.ContainsFunc(s.Runs, func(r *run) bool { return r.Status == "" }) {
				return false, t.handOver(ctx)
			}
			if !slices.ContainsFunc(s.Runs, func(r *run) bool { return r.Status != settled && r.Reason == "client" }) {
				break
			}
		}
		if t.Idle != nil && !told {
			told = true
			if t.Idle(t.id, t.awaited(s, busy)) {
				nudge(t.signaled)
			}
		}
		select {
		case <-ctx.Done():
			return false, context.Cause(ctx)
		case o := <-outcomes:
			told = false
			delete(busy, o.at)
			if r := s.Runs[o.at]; r.Status == settled || r.Attempt != o.attempt {
				continue
			}
			if o.err != nil && ctx.Err() != nil {
				return false, context.Cause(ctx)
			}
			if err = t.took(ctx, s, o, &seen); err != nil {
				return false, err
			}
			if err = t.saveResults(ctx, s); err != nil {
				return false, err
			}
			// A child can end before the call says that it waits for one.
			if err = t.useResults(ctx, s); err != nil {
				return false, err
			}
		case <-t.signaled:
			if err = t.hear(ctx); err != nil {
				return false, err
			}
			if t.Stop != nil {
				stopDevices(ErrStopped)
				t.cancelled(s)
				return false, ErrStopped
			}
			open := t.awaited(s, busy)
			if err = t.useResults(ctx, s); err != nil {
				return false, err
			}
			told = told && len(t.awaited(s, busy)) == len(open)
			for i := range busy {
				if s.Runs[i].Status == settled {
					delete(busy, i)
				}
			}
		case <-draining:
			draining = nil
			patience = time.After(drainTime)
		case <-patience:
			// The host keeps the calls. The next worker asks for them again.
			return false, t.handOver(ctx)
		case <-t.until(s):
			if err = t.expire(ctx, s); err != nil {
				return false, err
			}
		}
	}
	if !t.settledAll(s) {
		return true, nil
	}
	t.finishCalls(s)
	return false, t.refresh(ctx, s)
}

// refresh replaces the changes of materials that calls of one step made side by
// side. Each of them was made without the others, so the host merges them.
func (t *turn) refresh(ctx context.Context, s *step) error {
	if len(s.Patches) < 2 {
		return nil
	}
	var state object
	err := t.question(ctx, func(ctx context.Context) (err error) {
		state, err = t.askHost(ctx, "refresh_materials", js.Obj("patches", []any(s.Patches)), 25*time.Second, t.toolFacts(s, 0))
		return err
	})
	if refusedForGood(err) {
		t.log.Warn("changes of materials could not be merged, the last ones count", "error", err)
		return nil
	}
	if err != nil {
		return err
	}
	return t.amended(ctx, string(js.Stringify(obj(state.Get("materialsPatch")))))
}

// awaited are the calls that run now.
func (t *turn) awaited(s *step, busy map[int]bool) (out []Awaited) {
	for i, r := range s.Runs {
		if r.Status != settled && (busy[i] || r.Reason == "client") {
			out = append(out, Awaited{Dispatch: r.Action, Row: r.Row, Executor: t.executor(obj(s.Calls[i]))})
		}
	}
	return out
}

func (t *turn) settledAll(s *step) bool {
	return !slices.ContainsFunc(s.Runs, func(r *run) bool { return r.Status != settled })
}

// openRows adds the rows of the calls before any of them starts.
func (t *turn) openRows(s *step) {
	s.Usage, s.Cost = t.Usage, t.Cost
	var rows []store.NewTool
	for _, item := range s.Calls {
		r := &run{place: t.newPlace(obj(item)), Attempt: 1}
		rows = append(rows, t.openRow(r.place, obj(item), js.Obj()))
		s.Runs = append(s.Runs, r)
	}
	t.write(write{Tools: rows, Parent: t.Round.Answer})
}

func (t *turn) lanes(s *step) [][]int {
	at := map[object]int{}
	for i, call := range s.Calls {
		at[obj(call)] = i
	}
	var out [][]int
	for _, lane := range agentruntime.PlanLanes(s.Calls, agentruntime.EffectiveManifests(t.runState())) {
		var one []int
		for _, call := range lane {
			one = append(one, at[obj(call)])
		}
		out = append(out, one)
	}
	return out
}

// startCalls makes every call whose turn it is.
func (t *turn) startCalls(ctx context.Context, s *step, lanes [][]int, busy map[int]bool, seen *agentruntime.Discoveries, start func(int, *agentruntimev1.ExecuteToolRequest)) error {
	now := t.millis()
	var fresh, ready []int

	// Credential injection calls finish before sibling calls in the same step
	// so commands either observe the freshly injected credentials or get
	// blocked immediately on injection failure.
	firstPendingInject := -1
	for i, item := range s.Calls {
		if agentruntime.IsCredentialInjectionCall(obj(item)) && s.Runs[i].Status != settled {
			firstPendingInject = i
			break
		}
	}
	if firstPendingInject >= 0 {
		r := s.Runs[firstPendingInject]
		due := r.Status == waits && r.Reason != "client" && r.Reason != "child" && (r.Answer != "" || r.NextCheck > 0 && r.NextCheck <= now)
		switch {
		case busy[firstPendingInject] || r.Status == waits && !due:
		case r.Status == sent:
			if t.executor(obj(s.Calls[firstPendingInject])) != "device" {
				r.Deadline = now + t.toolTime(obj(s.Calls[firstPendingInject])).Milliseconds()
			}
			ready = append(ready, firstPendingInject)
		case !t.leaving():
			fresh = append(fresh, firstPendingInject)
		}
	} else {
		for _, lane := range lanes {
			for _, i := range lane {
				r := s.Runs[i]
				if r.Status == settled {
					continue
				}
				due := r.Status == waits && r.Reason != "client" && r.Reason != "child" && (r.Answer != "" || r.NextCheck > 0 && r.NextCheck <= now)
				switch {
				case busy[i] || r.Status == waits && !due:
				case r.Status == sent:
					// Somebody made this call before this worker had the turn. The
					// host knows whether it runs. If it does not, it has all its time.
					if t.executor(obj(s.Calls[i])) != "device" {
						r.Deadline = now + t.toolTime(obj(s.Calls[i])).Milliseconds()
					}
					ready = append(ready, i)
				case !t.leaving():
					fresh = append(fresh, i)
				}
				break
			}
		}
	}
	if len(fresh) > 0 && t.FailedCreds != nil {
		type blockedCall struct {
			at    int
			block object
		}
		var blocked []blockedCall
		var allowed []int
		for _, i := range fresh {
			if block := agentruntime.CredentialInjectionBlock(t.FailedCreds, obj(s.Calls[i])); block != nil {
				blocked = append(blocked, blockedCall{at: i, block: block})
			} else {
				allowed = append(allowed, i)
			}
		}
		if len(blocked) > 0 {
			for _, item := range blocked {
				call := obj(s.Calls[item.at])
				t.show("tool_start", js.Obj("parentMessageId", t.Round.Answer, "toolCalling", call))
				if err := t.settle(ctx, s, item.at, &agentruntimev1.ToolResult{
					Content:      js.String(item.block.Get("content")),
					ErrorJson:    string(js.Stringify(item.block.Get("error"))),
					MetadataJson: `{"attempts":0,"resultBlocked":true}`,
					StateJson:    string(js.Stringify(item.block.Get("state"))),
					Success:      false,
				}, seen); err != nil {
					return err
				}
			}
			if err := t.saveResults(ctx, s); err != nil {
				return err
			}
			return errChanged
		}
		fresh = allowed
	}
	if len(fresh) > 0 {
		if err := t.mayGoOn(ctx); err != nil {
			return err
		}
		before := make([]run, len(fresh))
		var open []state.Dispatch
		for n, i := range fresh {
			r := s.Runs[i]
			before[n] = *r
			r.Status = sent
			r.Deadline = now + t.toolTime(obj(s.Calls[i])).Milliseconds()
			if t.executor(obj(s.Calls[i])) == "client" {
				r.Status, r.Reason = waits, "client"
			}
			open = append(open, state.Dispatch{ID: r.Action, Executor: t.executor(obj(s.Calls[i]))})
		}
		t.change.Open = append(t.change.Open, open...)
		t.admitted = false // The calls take time, so the next request asks again.
		if err := t.commit(ctx); err != nil {
			t.change.Open = nil
			for n, i := range fresh {
				*s.Runs[i] = before[n]
			}
			return err
		}
	}
	for _, i := range append(fresh, ready...) {
		call := obj(s.Calls[i])
		if slices.Contains(fresh, i) {
			t.show("tool_start", js.Obj("parentMessageId", t.Round.Answer, "toolCalling", call))
		}
		if s.Runs[i].Status == waits {
			t.show("tool_execute", js.Obj("call", call, "deadline", float64(s.Runs[i].Deadline), "dispatchId", s.Runs[i].Action, "toolMessageId", s.Runs[i].Row))
			continue
		}
		start(i, t.toolRequest(s, i))
	}
	return nil
}

// mayGoOn ends the turn when its people lost the right to it. The account it runs
// as is only read once by each worker that takes the turn: when it begins, goes on
// after a wait, or comes from another worker. The previous engine reads it before
// every step.
func (t *turn) mayGoOn(ctx context.Context) error {
	var reason *store.Denied
	err := t.insist(ctx, func(ctx context.Context) (err error) {
		reason, err = t.Access.Allowed(ctx, t.plan.start)
		return err
	})
	if err == nil && reason == nil && !t.known {
		t.known = true
		reason = t.Access.OwnerDenied(ctx, t.plan.start)
	}
	if err == nil && reason != nil {
		return t.denied(reason)
	}
	t.admitted = err == nil
	return err
}

// denied is the error that ends the turn, or stops it like a user does.
func (t *turn) denied(d *store.Denied) error {
	if d.Quiet {
		t.log.Info("the turn stops, its people may not go on", "reason", d.Reason)
		if t.Stop == nil {
			t.Stop = &stopped{At: t.millis()}
		}
		return ErrStopped
	}
	if d.Gone {
		// The error names the message, which can still be there.
		t.log.Info("the turn ends, its conversation is gone", "reason", d.Reason)
		return &failure{t.gone()}
	}
	return &failure{js.Obj("errorType", "PermissionDenied", "message", d.Reason)}
}

// currentTool is the present name of the tool of a call. A call can have waited
// for its approval since the tool had another one. A connector can have that one
// too, and is what the call means then.
func (t *turn) currentTool(call object) string {
	identifier := js.String(call.Get("identifier"))
	if t.plan.known[identifier] != nil {
		return identifier
	}
	return agentruntime.CurrentTool(obj(t.plan.input().Get("renamedTools")), identifier)
}

func (t *turn) executor(call object) string {
	if tool := t.plan.known[t.currentTool(call)]; tool != nil && tool.GetExecutor() != "" {
		return tool.GetExecutor()
	}
	return "server"
}

// repeatable tells whether a call may run again when nobody knows how it ended.
func (t *turn) repeatable(call object) bool {
	return slices.Contains(t.plan.repeatable[t.currentTool(call)], js.String(call.Get("apiName")))
}

func apiOf(manifest object, call object) object {
	for _, api := range list(manifest.Get("api")) {
		if obj(api).Get("name") == call.Get("apiName") {
			return obj(api)
		}
	}
	return nil
}

func (t *turn) manifest(call object) object {
	return obj(agentruntime.EffectiveManifests(t.runState()).Get(js.String(call.Get("identifier"))))
}

func (t *turn) toolTime(call object) time.Duration {
	limit := defaultToolTime
	wanted, _ := agentruntime.ParseArguments(call.Get("arguments")).Get("timeout").(float64)
	if wanted <= 0 {
		wanted, _ = apiOf(t.manifest(call), call).Get("defaultTimeoutMs").(float64)
	}
	if wanted > 0 {
		limit = time.Duration(wanted) * time.Millisecond
	}
	return min(max(limit, leastToolTime), mostToolTime)
}

// toolRequest describes a call for whoever runs it.
func (t *turn) toolRequest(s *step, i int) *agentruntimev1.ExecuteToolRequest {
	call, r := obj(s.Calls[i]), s.Runs[i]
	identifier := js.String(call.Get("identifier"))
	manifest, onDevice := "", t.executor(call) == "device"
	if tool := t.plan.known[identifier]; onDevice {
		manifest = string(js.Stringify(t.manifest(call.With("identifier", t.currentTool(call)))))
	} else if tool == nil || tool.GetManifestJson() != "" {
		manifest = string(js.Stringify(t.manifest(call)))
	}
	facts := t.toolFacts(s, i)
	if known := agentruntime.ActivatorFacts(t.runState(), identifier); known != nil {
		facts.Set("knownTools", known)
	}
	runtime := js.Obj("run", js.Coalesce(t.plan.materials.Get("toolRun"), js.Undefined), "step", facts)
	if onDevice {
		runtime.Set("device", t.deviceFacts(call))
	}
	return &agentruntimev1.ExecuteToolRequest{
		DispatchId: r.Action, TurnId: t.id, Scope: t.plan.start.GetScope(), StepIndex: uint32(max(0, t.Step-1)),
		AssistantMessageId: t.Round.Answer, ToolMessageId: r.Row, ToolCallId: js.String(call.Get("id")),
		Identifier: identifier, ApiName: js.String(call.Get("apiName")), ArgumentsJson: argumentsText(call), Source: str(call.Get("type")),
		ManifestJson: manifest, DeadlineMs: r.Deadline, RuntimeJson: string(js.Stringify(runtime)),
		Continuation: r.Continuation, AnswerJson: r.Answer, Epoch: t.claim.Epoch,
	}
}

// toolFacts are the parts of the run that tools read.
func (t *turn) toolFacts(s *step, i int) object {
	call, messages := obj(s.Calls[i]), t.messages()
	mode := "single"
	if len(s.Calls) > 1 {
		mode = "batch"
	}
	index := 1.0
	for _, one := range list(obj(s.Usage.Get("tools")).Get("byTool")) {
		if obj(one).Get("name") == toolName(call) {
			calls, _ := obj(one).Get("calls").(float64)
			index += calls
		}
	}
	facts := js.Obj(
		"mode", mode, "model", t.model().ID, "provider", t.model().Provider, "attempt", float64(s.Runs[i].Attempt), "callIndex", index,
		"activatedSkills", agentruntime.ActivatedSkills(messages),
	).Assign(t.runsOn())
	if lost := s.Runs[i].Lost; lost > 0 {
		facts.Set("lost", float64(lost))
	}
	todos := agentruntime.LatestTodos(messages, t.nowText())
	if streak, ok := agentruntime.TodoStreaks(s.Calls, messages)[js.String(call.Get("id"))]; ok {
		facts.Set("todoCallStreak", float64(streak))
		if s.Todos != nil {
			todos = s.Todos
		}
	}
	if todos != nil {
		facts.Set("currentTodos", todos.Get("items"))
	}
	if t.Found != nil {
		facts.Set("discoveredAgentFiles", t.Found)
	}
	if s.Cost != nil {
		facts.Set("cost", s.Cost)
	}
	if s.Usage != nil {
		facts.Set("usage", s.Usage)
	}
	return facts
}

// activated are the tools that were activated, by an earlier turn or this one.
func (t *turn) activated() []any {
	ids := []any{}
	for _, tool := range t.Activated {
		ids = append(ids, obj(tool).Get("id"))
	}
	return ids
}

// enabled are the tools the turn has: those it began with and the activated.
func (t *turn) enabled() []any {
	return append(slices.Clone(list(t.plan.tools.Get("enabledToolIds"))), t.activated()...)
}

// runsOn is what the turn changed of the tools and the device it began with.
func (t *turn) runsOn() object {
	facts := js.Obj("activatedToolIds", t.activated())
	if device := t.plan.picked(); device != nil {
		facts.Set("device", device.Without("scope"))
		if scope := device.Get("scope"); scope != nil {
			facts.Set("deviceScope", scope)
		}
	}
	return facts
}

// deviceFacts are what the host knows of a run and a call on a device needs.
// The host sealed its own copy.
func (t *turn) deviceFacts(call object) object {
	ids := []any{}
	for id := range agentruntime.EffectiveManifests(t.runState()).All() {
		ids = append(ids, id)
	}
	facts := obj(t.plan.materials.Get("deviceRun")).Clone()
	if device := t.plan.picked(); device != nil {
		// Without one it is of the run's own kind, never of the one before.
		facts.Set("scope", device.Get("scope"))
	}
	if t.repeatable(call) {
		facts.Set("repeatable", true)
	}
	return facts.Assign(js.Obj(
		"id", t.plan.device.GetId(), "workingDirectory", t.plan.device.GetWorkingDirectory(), "knownToolIds", ids, "enabledToolIds", t.enabled(),
		"resultMaxLength", float64(t.plan.start.GetLimits().GetResultMaxLength()), "timeoutMs", float64(t.toolTime(call).Milliseconds()),
	))
}

// send makes one call and waits for its result. A call that did not start is
// made again, and one whose connection broke is asked for again: the host runs
// an attempt once. Limit is the time of the tool, and late how long after its
// deadline it may still report.
func (t *turn) send(ctx context.Context, on Tools, request *agentruntimev1.ExecuteToolRequest, limit, late time.Duration) (o outcome) {
	request = proto.CloneOf(request)
	started := false
	// silent is since when the host was not heard.
	silent := time.Now()
	receive := func(event *agentruntimev1.ExecuteToolEvent) error {
		started, silent = true, time.Now()
		switch kind := event.GetKind().(type) {
		case *agentruntimev1.ExecuteToolEvent_Progress:
			t.showAs("tool_progress", request.GetAssistantMessageId(), js.Obj(
				"childCall", kind.Progress.GetChildCallJson(), "content", kind.Progress.GetContent(),
				"toolCallId", request.GetToolCallId(), "toolMessageId", request.GetToolMessageId(),
			))
		case *agentruntimev1.ExecuteToolEvent_Result:
			o.result = kind.Result
		case *agentruntimev1.ExecuteToolEvent_Deferred:
			o.deferred = kind.Deferred
		}
		return nil
	}
	const soon = 200 * time.Millisecond
	for wait := soon; ; wait = min(2*wait, 5*time.Second) {
		asked := time.Now()
		left := time.Duration(request.GetDeadlineMs()-t.millis()) * time.Millisecond
		attempt, cancel := context.WithTimeout(ctx, left+late)
		err := on.ExecuteTool(attempt, request, receive)
		cancel()
		if o.result != nil || o.deferred != nil {
			return o
		}
		o.err = err
		if err == nil {
			o.err = connect.NewError(connect.CodeUnavailable, errors.New("the host closed the call without a result"))
		}
		code := connect.CodeOf(o.err)
		if code == connect.CodeDeadlineExceeded && !started && on == Tools(t.Host) {
			// It did not even say that it took the call.
			code = connect.CodeUnavailable
		}
		switch code {
		case connect.CodeAborted: // Whoever ran the call is gone.
			return o
		case connect.CodeDeadlineExceeded, connect.CodeNotFound, connect.CodePermissionDenied, connect.CodeInvalidArgument, connect.CodeFailedPrecondition:
			return o
		}
		// What never started cannot be lost, however long the host is away.
		// The engine sets its own limits to what it asks for itself.
		waiting := !started && code == connect.CodeUnavailable && !request.GetInternal()
		if silent.After(asked) {
			wait = soon
		}
		if ctx.Err() != nil || !waiting && time.Since(silent) > t.Outage {
			return o
		}
		select {
		case <-ctx.Done():
			return o
		case <-time.After(wait):
		}
		if !started {
			// The time a host could not be reached is not the tool's.
			request.DeadlineMs = t.millis() + limit.Milliseconds()
		}
	}
}

// took records what a call reported.
func (t *turn) took(ctx context.Context, s *step, o outcome, seen *agentruntime.Discoveries) error {
	r, call := s.Runs[o.at], obj(s.Calls[o.at])
	switch {
	case o.result != nil:
		return t.settle(ctx, s, o.at, o.result, seen)
	case o.deferred != nil:
		return t.postpone(s, o.at, o.deferred)
	}
	code := connect.CodeOf(o.err)
	lost := code != connect.CodeNotFound && code != connect.CodePermissionDenied && code != connect.CodeInvalidArgument && code != connect.CodeFailedPrecondition
	if lost && t.repeatable(call) && r.Lost < agentruntime.MaxToolRetries {
		r.Lost++
		t.again(r)
		return nil
	}
	var refused *connect.Error
	message := o.err.Error()
	if errors.As(o.err, &refused) {
		message = refused.Message()
	}
	kind := js.Obj("message", message, "type", "dispatch_failed")
	if lost {
		message = UnknownOutcome
		kind = js.Obj("code", "OUTCOME_UNKNOWN", "kind", agentruntime.ToolStop, "message", message)
	}
	return t.settle(ctx, s, o.at, &agentruntimev1.ToolResult{Content: message, ErrorJson: string(js.Stringify(kind))}, seen)
}

// again makes a call a second time.
func (t *turn) again(r *run) {
	r.Attempt++
	r.Status, r.Reason, r.Continuation, r.Answer, r.NextCheck = "", "", nil, "", 0
}

// settle stores the result of a call.
func (t *turn) settle(ctx context.Context, s *step, at int, from *agentruntimev1.ToolResult, seen *agentruntime.Discoveries) error {
	r, call := s.Runs[at], obj(s.Calls[at])
	result, more, err := resultOf(from)
	if err != nil {
		return err
	}
	if agentruntime.RetryTool(result, r.tries()) {
		t.again(r)
		return nil
	}
	blocked := more.Get("resultBlocked") == true
	r.Refused, r.Error = blocked || agentruntime.IsBlocked(result), ""
	if countsAsRun(r) {
		if !js.Truthy(result.Get("success")) {
			r.Error = rawText(agentruntime.ErrorOf(result))
		}
		result = agentruntime.NoteFailure(t.Guard, call, result)
	}
	result = seen.Show(result, blocked, js.Truthy(agentruntime.EffectiveManifests(t.runState()).Get("builtin-skills")))
	r.Status, r.Success = settled, js.Truthy(result.Get("success"))
	if agentruntime.IsCredentialInjectionCall(call) {
		t.FailedCreds = agentruntime.UpdateFailedCredentialInjections(t.FailedCreds, call, result)
	}
	r.Millis, _ = result.Get("executionTime").(float64)
	if !agentruntime.IsBlocked(result) {
		r.Cost, _ = more.Get("cost").(float64)
	}
	for _, other := range s.Runs {
		if other.Status == settled && other != r {
			r.Order++
		}
	}
	if result.Get("stop") == true && !isAgentCall(result) {
		t.Round.Halt = true
	}
	if agentruntime.IsTodoChange(call.Get("identifier"), call.Get("apiName")) {
		if todos := agentruntime.NormalizeTodos(obj(result.Get("state")).Get("todos"), t.nowText()); todos != nil {
			s.Todos = todos
		}
	}
	row := agentruntime.ToolRow(call, result, blocked)
	metadata := t.toolMetadata(r.place)
	t.remember(js.Obj(
		"content", result.Get("content"), "id", r.Row, "plugin", call, "pluginState", result.Get("state"), "role", "tool", "tool_call_id", call.Get("id"),
	))
	if waited(more) {
		metadata = obj(t.rowOf(r.Row).Get("metadata")).Clone()
	}
	t.finishRow(r.Row, row.Set("metadata", metadata.Assign(obj(more.Get("metadata"))).Assign(obj(row.Get("metadata")))), waited(more))
	stored := len(t.writes) - 1
	for _, anchor := range list(more.Get("anchors")) {
		t.anchor(r, obj(anchor))
	}
	most := agentruntime.MaxToolRetries + 1
	if agentruntime.IsBlocked(result) {
		most = 0
	}
	attempts, ok := more.Get("attempts").(float64)
	if !ok || attempts > 0 {
		attempts = float64(r.tries())
	}
	t.ran(call, result, more.Get("deviceExecutionTime"))
	if t.record != nil && len(s.Runs) == 1 {
		t.change.Set[lastPart] = js.Stringify(t.last)
	}
	t.writes[stored].Ends = []callEnd{t.showResult(r.Row, call, result, int(attempts), most)}
	t.change.Progress = true
	others, err := js.Parse(orElse(from.GetMessagesJson(), "[]"))
	if err != nil {
		return fmt.Errorf("messages of a tool: %w", err)
	}
	if at, whole := more.Get("wholeConversationAt").(float64); whole {
		if at >= s.RereadAt {
			s.Reread, s.RereadAt = list(others), at
		}
	} else {
		for _, message := range list(others) {
			t.put(conversationflow.Join(obj(message)))
		}
	}
	if patch, err := parseObject(from.GetMaterialsPatchJson(), "materials patch"); err != nil {
		return err
	} else if patch.Len() > 0 {
		s.Patches = append(s.Patches, patch)
	}
	return t.amended(ctx, from.GetMaterialsPatchJson())
}

// isAgentCall marks a result that asks for another agent. Its `stop` does not
// end the turn.
func isAgentCall(result object) bool {
	kind := obj(result.Get("state")).Get("type")
	return kind == "execSubAgent" || kind == "execSubAgents"
}

// waited marks the result of a call that waited for a child. The state of its
// row says what it waited for, and the result adds to that.
func waited(more object) bool { return more.Get("mergeState") == true }

// finishRow changes the row of a call in the conversation and the database.
// With merge set its state adds to the one the row has.
func (t *turn) finishRow(id string, row object, merge bool) {
	state, shown := row.Get("pluginState"), row.Get("pluginState")
	if merge {
		shown = objectOrNil(obj(t.rowOf(id).Get("pluginState")).Clone().Assign(obj(state)))
	}
	t.settleRow(id, js.Obj(
		"content", js.Coalesce(row.Get("content"), ""), "metadata", row.Get("metadata"), "pluginError", row.Get("pluginError"),
		"pluginState", shown, "updatedAt", t.nowText(),
	).Assign(ifSet("pluginIntervention", row.Get("pluginIntervention"))))
	progress := t.Progress
	t.write(write{Result: &store.ToolOutcome{
		ID: id, Content: js.AsString(row.Get("content")), Metadata: rawOf(row.Get("metadata")), State: rawOf(state), ReplaceState: !merge,
		Error: rawOf(row.Get("pluginError")), Intervention: rawOf(row.Get("pluginIntervention")),
	}, Progress: &progress})
}

func ifSet(key string, value any) object {
	if js.Nullish(value) {
		return js.Obj()
	}
	return js.Obj(key, value)
}

// resultOf reads a result as the rules know it, and what else came with it.
func resultOf(from *agentruntimev1.ToolResult) (result, more object, err error) {
	if more, err = parseObject(from.GetMetadataJson(), "tool metadata"); err != nil {
		return nil, nil, err
	}
	result = js.Obj("content", from.GetContent(), "success", from.GetSuccess(), "stop", from.GetStop())
	for key, text := range map[string]string{"error": from.GetErrorJson(), "state": from.GetStateJson()} {
		if text == "" {
			continue
		}
		value, err := js.Parse(text)
		if err != nil {
			return nil, nil, fmt.Errorf("tool %s: %w", key, err)
		}
		result.Set(key, value)
	}
	millis := more.Get("executionTime")
	if _, ok := millis.(float64); !ok {
		millis = 0.0
		if from.GetFinishedAtMs() > from.GetStartedAtMs() {
			millis = float64(from.GetFinishedAtMs() - from.GetStartedAtMs())
		}
	}
	result.Set("executionTime", millis)
	if work := more.Get("workRegistration"); js.Truthy(work) {
		result.Set("workRegistration", work)
	}
	return result, more, nil
}

// postpone records that a call goes on without anyone holding the line.
func (t *turn) postpone(s *step, at int, d *agentruntimev1.Deferred) error {
	r := s.Runs[at]
	body, err := parseObject(d.GetRequestJson(), "deferred call")
	if err != nil {
		return err
	}
	again := r.Status == waits
	r.Status, r.Reason, r.Continuation, r.Answer, r.NextCheck = waits, d.GetReason(), d.GetContinuation(), "", d.GetNextCheckMs()
	if r.News && r.Reason == "remote" {
		r.NextCheck = t.millis()
	}
	r.News, r.Held = false, body.Get("held") == true
	for _, anchor := range list(body.Get("anchors")) {
		t.anchor(r, obj(anchor))
	}
	state, metadata := obj(body.Get("state")), t.toolMetadata(r.place).Assign(obj(body.Get("metadata")))
	if child := d.GetChildTurnId(); child != "" {
		obj(metadata.Get("turnAction")).Set("childTurnId", child)
	}
	row := t.rowOf(r.Row)
	if state != nil {
		state = obj(row.Get("pluginState")).Clone().Assign(state)
	}
	t.settleRow(r.Row, js.Obj("metadata", metadata).Assign(ifSet("pluginState", objectOrNil(state))))
	progress := t.Progress
	t.write(write{Result: &store.ToolOutcome{ID: r.Row, Content: str(row.Get("content")), Metadata: rawOf(metadata), State: rawOf(state)}, Progress: &progress})
	if request := body.Get("request"); js.Truthy(request) && !again {
		t.tell("tool_input_required", js.Obj("dispatchId", r.Action, "request", request, "toolCallId", obj(s.Calls[at]).Get("id"), "toolMessageId", r.Row))
	}
	return nil
}

func objectOrNil(o object) any {
	if o == nil {
		return nil
	}
	return o
}

// anchor opens or fills a further row of a call. Its ID is also the dispatch
// under which its result arrives.
func (t *turn) anchor(r *run, a object) {
	id := str(a.Get("id"))
	if id == "" {
		return
	}
	done, known := r.Anchors[id]
	if done {
		return
	}
	call := obj(t.rowOf(r.Row).Get("plugin")).With("id", a.Get("toolCallId"))
	metadata := js.Obj("turnAction", js.Obj("actionId", id, "dispatchId", id, "childTurnId", js.Coalesce(a.Get("childTurnId"), js.Undefined)), "operationId", t.id).
		Assign(obj(a.Get("metadata")))
	change := js.Obj("content", js.Coalesce(a.Get("content"), ""), "metadata", metadata).
		Assign(ifSet("pluginState", a.Get("state"))).Assign(ifSet("pluginError", a.Get("error")))
	if agent := str(a.Get("agentId")); agent != "" {
		change.Set("agentId", agent)
	}
	if !known {
		// It hangs on the row of the call, not on the reply that made it.
		row := t.openRow(place{Action: id, Row: id}, call, change.With("parentId", r.Row))
		row.AgentID = str(a.Get("agentId"))
		t.write(write{Tools: []store.NewTool{row}, Parent: r.Row})
		if r.Anchors == nil {
			r.Anchors = map[string]bool{}
		}
	} else {
		t.finishRow(id, change, false)
	}
	r.Anchors[id] = a.Get("settled") == true
}

// useResults applies results and answers that arrived from outside, and saves
// them.
func (t *turn) useResults(ctx context.Context, s *step) error {
	before := len(t.Results)
	for at, r := range s.Runs {
		for id, done := range r.Anchors {
			body := t.Results[id]
			if body == nil || done {
				continue
			}
			signal, err := readSignal(body)
			if err != nil {
				return err
			}
			result, more, err := resultOf(signal.GetToolResult())
			if err != nil {
				return err
			}
			row := agentruntime.ToolRow(obj(t.rowOf(id).Get("plugin")), result, false)
			t.finishRow(id, row.Set("metadata", obj(t.rowOf(id).Get("metadata")).Clone().Assign(obj(more.Get("metadata"))).Assign(obj(row.Get("metadata")))), waited(more))
			r.Anchors[id] = true
			delete(t.Results, id)
		}
		body := t.Results[r.Action]
		if body == nil || r.Status == settled {
			continue
		}
		signal, err := readSignal(body)
		if err != nil {
			return err
		}
		if _, more, err := resultOf(signal.GetToolResult()); err != nil {
			return err
		} else if waited(more) && r.Status != waits {
			continue // What the call waits for belongs to the row first.
		}
		delete(t.Results, r.Action)
		if input := signal.GetToolInput(); input != nil {
			if r.Status == waits {
				r.Answer = input.GetAnswerJson()
			} else {
				r.News = true
			}
			continue
		}
		if r.Reason == "" {
			r.Reason = reasonOf(signal.GetSignalId())
		}
		if err = t.settle(ctx, s, at, signal.GetToolResult(), new(agentruntime.Discoveries)); err != nil {
			return err
		}
	}
	if len(t.Results) == before {
		return nil
	}
	return t.saveResults(ctx, s)
}

// saveResults saves the results that just came. The last one ends the wait: a
// page hears that the turn goes on before it hears the result.
func (t *turn) saveResults(ctx context.Context, s *step) error {
	if t.settledAll(s) {
		t.resumed()
	}
	return t.save(ctx, false)
}

// reasonOf is what a call would have said that it waits for, had the result not
// been faster. A result that lost its connection comes as a signal as well, and
// is one of the turn.
func reasonOf(signal string) string {
	switch {
	case strings.HasPrefix(signal, "tool_result:child:"), strings.HasPrefix(signal, "tool_result:group:"):
		return "child"
	case strings.HasPrefix(signal, "device_result:"):
		return "remote"
	}
	return ""
}

// until fires when a waiting call has to be looked after.
func (t *turn) until(s *step) <-chan time.Time {
	next := int64(0)
	for _, r := range s.Runs {
		at := r.NextCheck
		if r.Reason == "client" {
			at = r.Deadline
		}
		if r.Status == waits && at > 0 && (next == 0 || at < next) {
			next = at
		}
	}
	if next == 0 {
		return nil
	}
	return time.After(max(0, time.Duration(next-t.millis())*time.Millisecond))
}

// expire settles calls that a client did not answer in time.
func (t *turn) expire(ctx context.Context, s *step) error {
	now := t.millis()
	for at, r := range s.Runs {
		if r.Status == waits && r.Reason == "client" && r.Deadline <= now {
			timeout := t.toolTime(obj(s.Calls[at])).Milliseconds()
			if err := t.settle(ctx, s, at, &agentruntimev1.ToolResult{
				ErrorJson: `{"message":"Tool execution timed out","type":"timeout"}`, StartedAtMs: now - timeout, FinishedAtMs: now,
			}, new(agentruntime.Discoveries)); err != nil {
				return err
			}
		}
	}
	return t.saveResults(ctx, s)
}

// cancelled announces the end of calls that still run somewhere. Whatever they
// say from now on is not used.
func (t *turn) cancelled(s *step) {
	var ids []string
	for _, r := range s.Runs {
		if r.Status == sent || r.Status == waits {
			ids = append(ids, r.Action)
		}
	}
	if len(ids) == 0 {
		return
	}
	reason := "stopped"
	if t.Stop != nil && t.Stop.Reason != "" {
		reason = t.Stop.Reason
	}
	t.announce("cancelled:"+strings.Join(ids, ","), &agentruntimev1.TurnEvent{Kind: &agentruntimev1.TurnEvent_ToolCancelled{ToolCancelled: &agentruntimev1.ToolCancelled{DispatchIds: ids, Reason: reason}}})
}

// outside reports whether something else went on with the call while the turn
// waited. The previous engine parked the run then.
func outside(r *run) bool { return r.Reason != "" && r.Reason != "client" && !r.Held }

// countsAsRun reports whether the result of a call says how its tool does.
func countsAsRun(r *run) bool { return !r.Refused && !outside(r) }

// finishCalls adds up a step whose calls are all settled.
func (t *turn) finishCalls(s *step) {
	order := make([]int, len(s.Runs))
	took := 0.0
	for i, r := range s.Runs {
		order[r.Order] = i
		if !outside(r) {
			took += r.Millis
		}
	}
	t.Metrics.Tools(time.Duration(took * float64(time.Millisecond)))
	var done []agentruntime.ToolDone
	var outcomes []agentruntime.ToolOutcome
	for _, i := range order {
		r, call := s.Runs[i], obj(s.Calls[i])
		// A call that somebody else went on with does not count as one of the turn.
		if !outside(r) {
			t.countTool(call, r.Millis, r.Success, r.Cost)
		}
		row := t.rowOf(r.Row)
		if countsAsRun(r) {
			outcomes = append(outcomes, agentruntime.ToolOutcome{
				Call:    call,
				Content: row.Get("content"),
				Error:   string(r.Error),
				State:   obj(row.Get("pluginState")),
				Success: r.Success,
			})
		}
		result := js.Obj("success", r.Success, "state", row.Get("pluginState"))
		done = append(done, agentruntime.ToolDone{Call: call, Result: result})
	}
	t.Guard = agentruntime.CountFailures(t.Guard, outcomes)
	activated, found := agentruntime.Unlock(t.runState(), done, t.Step)
	t.Activated, t.Found, t.Unresolved = activated, found, 0
	for _, r := range s.Runs {
		if r.Reason == "child" && obj(t.rowOf(r.Row).Get("pluginState")).Get("onComplete") == "finish" {
			// The members have said it all, their supervisor adds nothing.
			t.Round.Halt = true
		}
	}
	if len(s.Reread) > 0 {
		// It was read before the calls had their results.
		talk := conversationflow.Transcript{Base: s.Reread}
		for _, r := range s.Runs {
			row, result := t.rowOf(r.Row), js.Obj()
			for _, key := range []string{"content", "metadata", "pluginError", "pluginIntervention", "pluginState", "updatedAt"} {
				if value := row.Get(key); !js.IsUndefined(value) {
					result.Set(key, value)
				}
			}
			talk.Settle(r.Row, result)
		}
		t.rebase(talk.Base)
	}
	if len(s.Runs) > 1 || slices.ContainsFunc(s.Runs, outside) {
		ids := make([]string, len(s.Runs))
		for i, r := range s.Runs {
			ids[i] = r.Row
		}
		t.reread(ids...)
	}
	t.Round.Next = t.Round.Answer
	if len(s.Runs) == 1 && !s.Together {
		t.Round.Next = s.Runs[0].Row
	}
	for _, r := range s.Runs {
		// It goes on where it waited, below what the members of a group said.
		if outside(r) {
			t.Round.Next = r.Row
		}
	}
	if last := len(s.Reread) - 1; last >= 0 {
		if t.rowOf(t.Round.Next) == nil {
			t.Round.Next = str(obj(s.Reread[last]).Get("id")) // The calls are in the summary.
		}
		s.Reread = nil
	}
	t.resumed()
}
