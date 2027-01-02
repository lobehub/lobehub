package replay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/rpc"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// stallTime is how long a turn may do nothing. Nothing in here waits for
// anything outside, so this only ends a replay that got stuck.
const stallTime = time.Minute

// player plays the world around the engine from one recording.
//
// The engine reads signals whenever it likes, and tools end in any order. So
// that a recording always gives the same requests, signals only arrive while
// the engine is between two steps, and calls end one at a time.
type player struct {
	in      *input
	line    int
	service *rpc.Service
	rows    *memory
	// quit ends the engine. The recording has nothing more to say then.
	quit context.CancelFunc

	mu    sync.Mutex
	alive *time.Timer
	clock time.Time
	// at is the iteration the turn has reached.
	at       int
	ids      int
	counts   map[string]int
	open     map[string]*result
	gates    map[string]chan struct{}
	stored   map[string]object
	over     bool
	requests []*Request
	// unmatched are calls without a recorded result. They matter as soon as
	// something depends on them.
	unmatched []string

	// early is set when the engine looked again before it asked anything.
	early bool

	missing, problems, warnings []string
	unsupported                 string
	end                         *End
}

func newPlayer(in *input, line int) *player {
	rows := &memory{}
	if id := in.start.GetAssistantMessageId(); id != "" {
		// LobeHub adds the first answer together with the question.
		own, _ := json.Marshal(map[string]string{"operationId": in.start.GetTurnId()})
		rows.open(store.NewAnswer{ID: id, ParentID: in.start.GetUserMessageId(), Metadata: own, Model: in.start.GetRoute().GetModel(), Provider: in.start.GetRoute().GetProvider()})
		rows.row(id).Set("content", store.FirstAnswer)
	}
	input, _ := js.Parse(in.start.GetContext().GetMaterialsJson())
	rows.summed(obj(obj(input).Get("input")).Get("messages"))
	return &player{
		in: in, line: line, rows: rows, counts: map[string]int{}, open: map[string]*result{},
		gates: map[string]chan struct{}{}, stored: map[string]object{}, clock: time.UnixMilli(max(in.iterations[0].time, 1)),
	}
}

// play runs the turn. The error is one of this process; what the recording has
// to do with it is in the fields.
func (p *player) play(ctx context.Context) error {
	ctx, p.quit = context.WithCancel(ctx)
	defer p.quit()
	stalled := false
	p.alive = time.AfterFunc(stallTime, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		stalled = true
		p.quit()
	})
	defer p.alive.Stop()

	// The execution state lives in a Redis inside this process, without a port.
	// Its clock stands still, or leases would end when the recorded time moves.
	server := miniredis.NewMiniRedis()
	server.SetTime(p.clock)
	defer server.Close()
	db := redis.NewClient(&redis.Options{
		Dialer:     func(context.Context, string, string) (net.Conn, error) { return server.Dial() },
		MaxRetries: -1, PipelinePoolSize: -1, ContextTimeoutEnabled: true, DisableIdentity: true,
	})
	defer db.Close()
	log := slog.New(&remarks{player: p})
	turns := state.New(db, state.Config{Deployment: "replay", Worker: "replay"})
	p.service = rpc.New(rpc.Config{Ledger: turns, Log: slog.New(slog.DiscardHandler)})
	e := engine.New(turns, engine.Config{
		Slots: 1, Store: p.rows, Host: p, Device: p, Models: p, Access: p, Snapshots: p, Names: agentruntime.ParseToolNames(p.in.names), Log: log,
		Now: p.now, NewID: func() string { return p.nextID("id_%d") }, Mark: func() string { return p.nextID("%024x") },
		RowID: p.rowID, Idle: p.idle, After: p.after, Recorded: true,
	})

	started, err := p.service.Start(ctx, p.in.start)
	if err != nil {
		return fmt.Errorf("start: %w", err)
	}
	if started.GetNeedCatalog() {
		p.missing = append(p.missing, "start.toolset.catalogJson")
		return nil
	}
	p.mu.Lock()
	p.enter()
	p.mu.Unlock()
	for !p.stopped() {
		err = e.Continue(ctx, p.in.op)
		p.mu.Lock()
		if stalled {
			p.mu.Unlock()
			return fmt.Errorf("the engine did nothing for %s", stallTime)
		}
		p.mu.Unlock()
		if p.stopped() {
			break
		}
		if errors.Is(err, engine.ErrNotDue) {
			p.finish(true)
			break
		}
		if err != nil {
			return err
		}
		view, err := turns.Inspect(ctx, p.in.op)
		if err != nil {
			return err
		}
		if view == nil || view.Phase == string(state.Finished) {
			p.finish(false)
			break
		}
		p.mu.Lock()
		moved := p.next()
		p.mu.Unlock()
		if !moved {
			p.finish(true)
			break
		}
	}
	p.end = p.rows.end()
	return nil
}

func (p *player) stopped() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.over
}

// stop ends the replay. The caller holds the lock and has said why.
func (p *player) stop() {
	p.over = true
	p.quit()
}

func (p *player) lack(what ...string) {
	p.missing = append(p.missing, what...)
	p.stop()
}

func (p *player) problem(format string, args ...any) {
	p.problems = append(p.problems, fmt.Sprintf(format, args...))
	p.stop()
}

func (p *player) warn(text string) {
	if !slices.Contains(p.warnings, text) {
		p.warnings = append(p.warnings, text)
	}
}

func (p *player) now() time.Time {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.clock
}

func (p *player) nextID(format string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ids++
	return fmt.Sprintf(format, p.ids)
}

// after moves the clock instead of waiting.
func (p *player) after(wait time.Duration) <-chan time.Time {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.clock = p.clock.Add(wait)
	over := make(chan time.Time, 1)
	over <- p.clock
	return over
}

// current is the iteration the turn is in, or nil after the last one.
func (p *player) current() *iteration {
	if p.at < len(p.in.iterations) {
		return p.in.iterations[p.at]
	}
	return nil
}

// next goes on to the iteration after a step. It reports whether it did: the
// one that was reached stays as long as the model was not asked.
func (p *player) next() bool {
	now := p.current()
	if p.over || now == nil || now.used == 0 && len(now.calls) > 0 {
		return false
	}
	if now.used < len(now.calls) {
		return false // The end reports what is left.
	}
	if p.at++; p.current() == nil {
		return false
	}
	p.enter()
	return true
}

// enter sets the clock and delivers what arrived before the request.
func (p *player) enter() {
	now := p.current()
	if len(now.lacks) > 0 {
		p.lack(now.lacks...)
		return
	}
	p.clock = time.UnixMilli(now.time)
	for i, signal := range now.before {
		p.deliver(signal, fmt.Sprintf("%s.before[%d]", now.at, i))
	}
}

func (p *player) deliver(signal *agentruntimev1.SignalRequest, at string) {
	if p.over {
		return
	}
	if signal.TurnId == "" {
		signal.TurnId = p.in.op
	}
	if signal.SignalId == "" {
		signal.SignalId = at
	}
	if signal.SentAtMs == 0 {
		signal.SentAtMs = p.clock.UnixMilli()
	}
	// The recording ends the replay with the context of the engine, and a
	// signal must not be lost to that.
	reply, err := p.service.Signal(context.Background(), signal)
	if err != nil {
		p.problem("%s was refused: %v", at, err)
	} else if status := reply.GetStatus(); status != agentruntimev1.SignalStatus_SIGNAL_STATUS_ACCEPTED {
		p.problem("%s was not accepted: %s", at, strings.TrimPrefix(status.String(), "SIGNAL_STATUS_"))
	}
}

// rowID gives a new row the ID it had in the recording.
func (p *player) rowID(row engine.Row) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch row.Role {
	case "assistant":
		for i := p.at; i < len(p.in.iterations); i++ {
			one := p.in.iterations[i]
			if one.kind == summaryKind || len(one.calls) == 0 && one.answer == "" || one.used > 0 {
				continue
			}
			if one.answer == "" {
				p.lack(one.lacks...)
				return row.ID
			}
			return one.answer
		}
		if !p.over && !p.in.interrupted {
			p.problems = append(p.problems, "the engine asks for another answer after the last recorded one")
		}
		p.stop()
	case "tool":
		for _, one := range p.in.iterations {
			if one.answer != row.Answer || one.kind == summaryKind {
				continue
			}
			for _, r := range one.results {
				if r.call != row.Call || r.opened {
					continue
				}
				r.opened = true
				if r.row == "" {
					p.unmatched = append(p.unmatched, r.at+".messageId")
					p.open[row.ID] = r
					return row.ID
				}
				p.open[r.row] = r
				return r.row
			}
			p.unmatched = append(p.unmatched, fmt.Sprintf("%s.toolResults: no entry for %s", one.at, row.Call))
			return row.ID
		}
		p.unmatched = append(p.unmatched, "toolResults: no entry for "+row.Call)
	case "user":
		// It joins before the step that shows it.
		for _, one := range p.in.iterations[p.at:] {
			if id := one.user; id != "" {
				one.user = ""
				return id
			}
		}
	case "compressedGroup":
		if now := p.current(); now != nil && now.group != "" {
			return now.group
		}
	}
	return row.ID
}

// idle lets the engine go on: with the recorded signals between two steps, and
// with the next result while it waits for calls.
func (p *player) idle(_ string, open []engine.Awaited) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.alive.Reset(stallTime)
	if p.over {
		return false
	}
	if len(open) == 0 {
		p.next()
		return false
	}
	// The order of the results is the one in which the calls ended.
	first, order := open[0], -1
	for _, one := range open {
		if at := p.order(p.open[one.Row]); at >= 0 && (order < 0 || at < order) {
			first, order = one, at
		}
	}
	if first.Executor != "client" {
		p.gate(first.Row) <- struct{}{}
		return false
	}
	r := p.open[first.Row]
	if r == nil || r.result == nil || len(r.lacks) > 0 {
		p.withoutResult(r, first.Row)
		return false
	}
	r.ran = true
	r.result.DispatchId = first.Dispatch
	p.deliver(&agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: r.result}}, r.at)
	return true
}

func (p *player) order(r *result) int {
	if r == nil {
		return -1
	}
	n := 0
	for _, one := range p.in.earlier {
		if n++; one == r {
			return n
		}
	}
	for _, iteration := range p.in.iterations {
		for _, one := range iteration.results {
			if n++; one == r {
				return n
			}
		}
	}
	return -1
}

func (p *player) gate(row string) chan struct{} {
	if p.gates[row] == nil {
		p.gates[row] = make(chan struct{}, 1)
	}
	return p.gates[row]
}

func (p *player) withoutResult(r *result, row string) {
	switch {
	case len(p.unmatched) > 0:
		p.lack(p.unmatched...)
	case r == nil:
		p.lack("toolResults: no result for the row " + row)
	default:
		p.lack(r.lacks...)
	}
}

// asks notes when everything was just collected for the request the engine is
// about to make, and it looked again all the same. It has to before a summary,
// also when the recording has none, and in a later step, which follows one that
// it gave up.
func (p *player) asks(kind string, step int) {
	if p.early && len(p.requests) == 0 && kind == turnKind && step == 0 && p.in.opens() {
		p.problem("the engine looks again before the first request, for which everything was just collected")
	}
}

// Call answers a model request.
func (p *player) Call(ctx context.Context, request *engine.Request, _ func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.alive.Reset(stallTime)
	if len(p.unmatched) > 0 && !p.over {
		// The rows are part of the request.
		p.lack(p.unmatched...)
	}
	if p.over {
		return nil, context.Canceled
	}
	kind := turnKind
	switch {
	case request.Summary:
		kind = summaryKind
	case request.Closing:
		kind = closingKind
	}
	now := p.current()
	more := now != nil && now.used < len(now.calls)
	if !more && p.in.interrupted {
		p.stop()
		return nil, context.Canceled
	}
	route, session := routeOf(request.Route), any(nil)
	if more {
		if own := now.calls[now.used].route; !js.Nullish(own) {
			route = own
		}
		session = now.calls[now.used].session
	}
	step := request.Step - 1
	p.asks(kind, step)
	p.request(kind, step, route, session, request.Payload, request.Activations)
	if len(p.problems) > 0 {
		return nil, context.Canceled
	}
	if p.in.first != nil && len(p.requests) == 1 && request.Step == 1 && kind == turnKind {
		messages, _ := js.AsArray(request.Payload.Get("messages"))
		if js.StableDigest(messages) != js.StableDigest(p.in.first) {
			p.warn("the first request differs from start.context.firstMessagesJson")
		}
	}
	if !more {
		p.problem("the engine asks once more after the last recorded call")
		return nil, context.Canceled
	}
	if now.kind != "" && now.kind != kind || now.kind == "" && kind == summaryKind {
		p.problem("%s is a %s, but the engine asks for a %s", now.at, js.Or(now.kind, turnKind), kind)
		return nil, context.Canceled
	}
	if now.step >= 0 && now.step != step {
		p.warn(fmt.Sprintf("%s has step %d, the engine is at step %d", now.at, now.step, step))
	}
	c := now.calls[now.used]
	now.used++
	switch {
	case c.unsupported != "":
		p.unsupported = c.unsupported
		p.stop()
		return nil, context.Canceled
	case len(c.lacks) > 0:
		p.lack(c.lacks...)
		return nil, context.Canceled
	case c.failure != nil:
		return c.completion, c.failure
	}
	return c.completion, nil
}

// RelayModelCall is never asked for, because the engine is told that Call has
// the answers of devices as well.
func (p *player) RelayModelCall(context.Context, *agentruntimev1.RelayModelCallRequest, func(*agentruntimev1.RelayModelCallEvent) error) error {
	return errors.New("a recording has no devices")
}

// ExecuteTool answers a call. The recording has one result for a call, however
// often the engine tried.
func (p *player) ExecuteTool(ctx context.Context, request *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
	done := func(result *agentruntimev1.ToolResult) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: result}})
	}
	if request.GetInternal() {
		state, err := p.internal(request)
		if err != nil {
			return err
		}
		return done(&agentruntimev1.ToolResult{Success: true, StateJson: string(js.Stringify(state))})
	}
	p.mu.Lock()
	gate := p.gate(request.GetToolMessageId())
	p.mu.Unlock()
	select {
	case <-gate:
	case <-ctx.Done():
		return ctx.Err()
	}
	r := p.resultFor(request)
	switch {
	case r == nil:
		return context.Canceled
	case r.deferred != nil:
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: r.deferred}})
	}
	return done(r.result)
}

func (p *player) resultFor(request *agentruntimev1.ExecuteToolRequest) *result {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.over {
		return nil
	}
	r := p.open[request.GetToolMessageId()]
	for _, one := range p.in.earlier {
		if r == nil && one.row == request.GetToolMessageId() {
			r = one
		}
	}
	if r != nil && r.deferred != nil && r.ran {
		// The engine asks again, with an answer or after a while.
		next := p.later(r)
		if next == nil {
			p.problem("%s: the engine asks again for the call that waits, and nothing follows", r.at)
			return nil
		}
		r = next
		p.open[r.row] = r
	}
	if r == nil || len(r.lacks) > 0 || r.row == "" {
		p.withoutResult(r, request.GetToolMessageId())
		return nil
	}
	r.opened, r.ran = true, true
	return r
}

// later is the next result of the same call.
func (p *player) later(r *result) *result {
	all := slices.Clone(p.in.earlier)
	for _, one := range p.in.iterations {
		all = append(all, one.results...)
	}
	for _, one := range all {
		if one.call == r.call && one.row == r.row && !one.opened {
			return one
		}
	}
	return nil
}

// internal does what the engine asks the host for itself.
func (p *player) internal(request *agentruntimev1.ExecuteToolRequest) (object, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch request.GetApiName() {
	case "anchor_user_message":
		// No request shows where a message is stored.
		return js.Obj(), nil
	case "refresh_materials":
		return p.merged()
	case "find_deleted_sources":
		// A trace does not say it, so what was lost counts as closed to the user.
		return js.Obj("deleted", []any{}), nil
	case "check_context_sources", "find_held_documents":
	case "look_again", "find_unused_document_sources":
		if p.in.fresh {
			break
		}
		fallthrough
	default:
		p.unsupported = "the engine asks the host for " + request.GetApiName()
		p.stop()
		return nil, context.Canceled
	}
	arguments, _ := js.Parse(request.GetArgumentsJson())
	ids, _ := js.AsArray(obj(arguments).Get("ids"))
	switch request.GetApiName() {
	case "look_again":
		p.early = p.early || len(p.requests) == 0
		// What did change is in the changes of the results.
		return js.Obj(), nil
	case "find_unused_document_sources":
		unused := p.unused(ids)
		p.warn(fmt.Sprintf("long snapshots: %d documents are no source any more", len(unused)))
		return js.Obj("unused", unused), nil
	}
	if request.GetApiName() == "find_held_documents" {
		// A trace does not say what was found. This finds a binding that the list of
		// documents has, and leaves out no result for want of its document.
		held := js.Obj()
		for _, id := range ids {
			held.Set(js.AsString(id), []any{id})
		}
		return js.Obj("held", held), nil
	}
	revoked, now := []any{}, p.current()
	for _, source := range ids {
		if now != nil && now.revoked[js.AsString(source)] {
			revoked = append(revoked, source)
		}
	}
	return js.Obj("revoked", revoked), nil
}

// unused are the documents that these snapshots name and that the turn could
// read all the time. Only the database of that time knows which of them no
// request had shown. To drop one that could be read must not change a request,
// whether it was shown or not, so this tests what the engine does with the
// answer, and not the answer.
func (p *player) unused(ids []any) []any {
	skip, out := map[string]bool{}, []any{}
	for _, one := range p.in.iterations {
		for source := range one.revoked {
			skip[source] = true
		}
	}
	for _, id := range ids {
		sources, _ := js.AsArray(p.in.snapshots[js.AsString(id)].Get("sourceIds"))
		for _, source := range sources {
			if name := js.AsString(source); strings.HasPrefix(name, "document:") && !skip[name] {
				skip[name] = true
				out = append(out, name)
			}
		}
	}
	return out
}

// merged is what the changes of the last calls came to.
func (p *player) merged() (object, error) {
	for i := len(p.in.iterations) - 1; i >= 0; i-- {
		if one := p.in.iterations[i]; one.used == 0 {
			continue
		} else if one.changes != nil {
			return js.Obj("materialsPatch", one.changes), nil
		} else {
			p.lack(one.at + ".contextChanges")
			return nil, context.Canceled
		}
	}
	p.unsupported = "several results of earlier calls change the context"
	p.stop()
	return nil, context.Canceled
}

func (p *player) OnTurnEvent(context.Context, *agentruntimev1.TurnEvent) error { return nil }

// Allowed lets the turn go on: it did when it was recorded.
func (p *player) Allowed(context.Context, *agentruntimev1.StartRequest) (*store.Denied, error) {
	return nil, nil
}

func (p *player) OwnerDenied(context.Context, *agentruntimev1.StartRequest) *store.Denied { return nil }

// Load reads snapshots of earlier turns from the recording. One that it does
// not mention is unknown, which is not the same as expired.
func (p *player) Load(_ context.Context, _ string, ids []string) (map[string]*js.Object, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := map[string]*js.Object{}
	input, _ := js.Parse(p.in.start.GetContext().GetMaterialsJson())
	history := map[string]bool{}
	answers(obj(obj(input).Get("input")).Get("messages"), false, history)
	var unknown []string
	for _, id := range ids {
		snapshot, known := p.in.snapshots[id]
		if own := p.stored[id]; own != nil {
			snapshot, known = own, true
		}
		if _, sent := p.in.start.GetContext().GetSnapshotsJson()[id]; !known && !sent && history[id] {
			unknown = append(unknown, "snapshots."+id)
		}
		if snapshot != nil {
			out[id] = snapshot
		}
	}
	if len(unknown) > 0 && !p.over {
		p.lack(unknown...)
	}
	if p.over {
		return nil, context.Canceled
	}
	return out, nil
}

// answers collects the IDs of answers, those inside a group of messages too.
func answers(value any, inside bool, into map[string]bool) {
	if items, ok := js.AsArray(value); ok {
		for _, item := range items {
			answers(item, inside, into)
		}
		return
	}
	node := obj(value)
	if node == nil {
		return
	}
	id, role := js.AsString(node.Get("id")), js.AsString(node.Get("role"))
	if id != "" && (role == "assistant" || inside && role == "") {
		into[id] = true
	}
	answers(node.Get("children"), true, into)
	for _, key := range []string{"members", "tasks", "compressedMessages", "pinnedMessages", "messages"} {
		answers(node.Get(key), false, into)
	}
}

func (p *player) Commit(_ context.Context, _, id string, snapshot *js.Object) (*js.Object, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stored[id] == nil {
		p.stored[id] = snapshot
	}
	return p.stored[id], nil
}

func (p *player) Replace(_ context.Context, _, id string, snapshot *js.Object) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stored[id] != nil {
		p.stored[id] = snapshot
	}
	return nil
}

// finish compares the end of the turn with the end of the recording.
func (p *player) finish(waits bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	say := func(format string, args ...any) { p.problems = append(p.problems, fmt.Sprintf(format, args...)) }
	for i := p.at; i < len(p.in.iterations); i++ {
		one := p.in.iterations[i]
		switch {
		case len(one.calls) == 0 && i > p.at:
			say("%s was not used: the turn ended before its signals", one.at)
		case one.used < len(one.calls):
			say("%s.calls: %d of %d were used", one.at, one.used, len(one.calls))
		}
	}
	if waits && len(p.problems) > 0 {
		say("the turn still waits for something the recording does not bring")
	}
	all := slices.Clone(p.in.earlier)
	for _, one := range p.in.iterations {
		all = append(all, one.results...)
	}
	for _, r := range all {
		text, written := p.rows.text(r.row)
		switch {
		case r.ran:
		case !r.opened && !written:
			say("%s was not used", r.at)
		case r.content != nil && *r.content != text:
			say("%s was not asked for: the engine answered the call itself, with other text", r.at)
		}
	}
	if !waits {
		for _, one := range p.unmatched {
			// Nothing came after these calls.
			p.warn(one)
		}
	}
}

// remarks keeps what the engine logs.
type remarks struct {
	player *player
	attrs  []slog.Attr
}

func (r *remarks) Enabled(_ context.Context, level slog.Level) bool { return level >= slog.LevelWarn }

func (r *remarks) Handle(_ context.Context, record slog.Record) error {
	text := record.Message
	add := func(a slog.Attr) bool {
		text += fmt.Sprintf("; %s: %v", a.Key, a.Value)
		return true
	}
	for _, a := range r.attrs {
		add(a)
	}
	record.Attrs(add)
	r.player.mu.Lock()
	defer r.player.mu.Unlock()
	if !r.player.over {
		r.player.warn(text)
	}
	return nil
}

func (r *remarks) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &remarks{r.player, append(slices.Clone(r.attrs), attrs...)}
}

func (r *remarks) WithGroup(string) slog.Handler { return r }
