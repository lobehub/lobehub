package tracing

import (
	"encoding/json"
	"fmt"
	"runtime/debug"
	"slices"
	"strings"
	"sync"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// about is what a trace has to know when its turn is gone.
type about struct {
	Root      string `json:"root"`
	Path      string `json:"path"`
	Operation string `json:"operationId"`
	Agent     string `json:"agentId"`
	Topic     string `json:"topicId"`
	User      string `json:"userId"`
	Model     string `json:"model"`
	Provider  string `json:"provider"`
	StartedAt int64  `json:"startedAt"`
	// Signals adds what the previous engine recorded around each step.
	Signals bool `json:"signals,omitempty"`
}

// place is what stays of it while the recording is cleaned up.
type place struct {
	Root string `json:"root,omitempty"`
	Path string `json:"path"`
}

// Open returns where to record a turn, or nil when the host does not want that.
func (s *Service) Open(start *agentruntimev1.StartRequest) engine.Record {
	policy, scope := start.GetTrace(), start.GetScope()
	if !policy.GetRecord() {
		return nil
	}
	a := about{
		Root: policy.GetPrefix(), Path: snapshotPath(scope.GetAgentId(), scope.GetTopicId(), start.GetTurnId()), Operation: start.GetTurnId(),
		Agent: scope.GetAgentId(), Topic: scope.GetTopicId(), User: scope.GetUserId(), Model: start.GetRoute().GetModel(), Provider: start.GetRoute().GetProvider(),
		StartedAt: s.now().UnixMilli(), Signals: policy.GetCaptureSignals() && scope.GetVisitor() == nil,
	}
	if a.Path == "" || !rootPath.MatchString(a.Root) || !strings.HasSuffix(a.Root, "/"+fingerprint([]byte(a.Operation))+"/") {
		s.log.Error("a turn is not recorded: its trace has no valid place", observe.OperationID, start.GetTurnId())
		return nil
	}
	// The model that was selected, which can differ from the one that serves.
	var materials struct {
		Model struct{ Requested struct{ Model string } }
	}
	if err := json.Unmarshal([]byte(start.GetContext().GetMaterialsJson()), &materials); err == nil && materials.Model.Requested.Model != "" {
		a.Model = materials.Model.Requested.Model
	}
	r := &record{service: s, path: a.Path, root: a.Root, turn: a.Operation, pool: newRecorded()}
	r.about, _ = json.Marshal(a)
	r.idle.L = &r.mu
	return r
}

// record collects the parts of one turn. The turn hands over values that never
// change again. Writing them as JSON takes time in long conversations, so a
// goroutine does that while the turn goes on.
type record struct {
	service    *Service
	about      []byte
	path, turn string
	// root is where the recording is.
	root string

	mu   sync.Mutex
	idle sync.Cond
	// items are in the order of the turn, the first ones are ready to be saved.
	items []*item
	ready int
	busy  bool
	// taken are the items of the save that is under way.
	taken int
	gap   bool
	// lost is set when values are gone that later parts would refer to.
	lost bool

	closed bool

	pool *recorded // only for the goroutine that writes
}

type item struct {
	part engine.Part
	// llmCall and body are a request that left.
	llmCall string
	body    []byte

	saved []byte
	// name is set for a part that goes to the bucket by itself.
	name string
	// last is part of the trace only when its save succeeds.
	last bool
}

func (r *record) Path() string { return r.path }

func (r *record) Add(part engine.Part) { r.queue(&item{part: part}) }

func (r *record) Sent(step int, llmCall string, body []byte) {
	r.queue(&item{part: engine.Part{Step: step}, llmCall: llmCall, body: body})
}

func (r *record) queue(items ...*item) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return
	}
	r.items = append(r.items, items...)
	if !r.busy && len(items) > 0 {
		r.busy = true
		go r.write()
	}
}

// write encodes what is queued and ends.
func (r *record) write() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for r.ready < len(r.items) {
		one := r.items[r.ready]
		if r.lost {
			r.pool, r.lost = newRecorded(), false
		}
		r.mu.Unlock()
		saved, err := r.encode(one)
		r.mu.Lock()
		if r.closed {
			break
		}
		if err != nil {
			r.service.log.Error("a part of a trace could not be written", observe.OperationID, r.turn, "step", one.part.Step, "error", err)
			// Its values may be missing from now on.
			r.gap, r.lost = true, true
		}
		if len(saved) >= largeBody && one.part.End == nil {
			if r.service.bodies.reserve(len(saved)) {
				one.name = bodyName(saved)
			} else {
				r.service.log.Warn("a part of a trace was left out, too many are being stored", observe.OperationID, r.turn, "step", one.part.Step, "bytes", len(saved))
				saved, r.gap, r.lost = nil, true, true
			}
		}
		one.saved, one.body, one.part.Fields, one.part.Assembly = saved, nil, nil, nil
		r.ready++
	}
	r.busy = false
	r.idle.Broadcast()
}

func (r *record) encode(one *item) (saved []byte, err error) {
	defer func() {
		if cause := recover(); cause != nil {
			err = fmt.Errorf("%v\n%s", cause, debug.Stack())
		}
	}()
	fields, end := one.part.Fields, one.part.End
	switch {
	case one.llmCall != "":
		fields = r.pool.request(one.llmCall, one.body)
	case one.part.Assembly != nil:
		fields = r.pool.assembly(one.part.Assembly)
	case end != nil:
		return js.Stringify(allowed(end)), nil
	}
	kept := allowed(fields)
	if pooled := one.llmCall != "" || one.part.Assembly != nil; pooled && kept != fields {
		// The new values are gone with the field that held them.
		r.pool = newRecorded()
	}
	return compress(js.Stringify(kept)), nil
}

// allowed leaves out the fields that hold a secret, and names them.
func allowed(fields *js.Object) *js.Object {
	var withheld []any
	for name, value := range fields.All() {
		if secret(name) || !harmless(value, 0) {
			withheld = append(withheld, name)
		}
	}
	if withheld == nil {
		return fields
	}
	out := js.Obj()
	for name, value := range fields.All() {
		if !slices.Contains(withheld, any(name)) {
			out.Set(name, value)
		}
	}
	turn := js.AsObject(out.Get("turn"))
	return out.Set("turn", turn.With("withheld", withheld))
}

func (r *record) Pending(last ...engine.Part) *state.Trace {
	r.mu.Lock()
	// These were part of a save that did not happen. Nothing refers to them.
	if n := len(r.items); r.taken > 0 {
		r.items = slices.DeleteFunc(r.items, func(one *item) bool {
			if one.last && one.name != "" {
				r.service.bodies.free(len(one.saved))
			}
			return one.last
		})
		r.ready -= n - len(r.items)
		r.taken = 0
	}
	r.mu.Unlock()
	more := make([]*item, len(last))
	for i, part := range last {
		more[i] = &item{part: part, last: true}
	}
	r.queue(more...)
	r.mu.Lock()
	defer r.mu.Unlock()
	// What happened must be saved with the state that follows from it. Requests
	// can go with a later save: a worker that takes over makes them again.
	for r.busy && slices.ContainsFunc(r.items[r.ready:], func(one *item) bool { return one.llmCall == "" && one.part.Assembly == nil }) {
		r.idle.Wait()
	}
	out := &state.Trace{About: r.about, Gap: r.gap}
	r.taken = r.ready
	for _, one := range r.items[:r.ready] {
		if one.part.End != nil {
			out.End = one.saved
		} else if one.saved != nil || one.part.Last {
			body := one.saved
			if one.name != "" {
				body = r.service.refer(one.name, len(one.saved))
			}
			out.Items = append(out.Items, state.TraceItem{Step: one.part.Step, Last: one.part.Last, Body: body})
		}
	}
	if len(out.Items) == 0 && out.End == nil && !out.Gap {
		return nil
	}
	return out
}

func (r *record) Saved(kept bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, one := range r.items[:r.taken] {
		switch {
		case one.name == "":
		case kept:
			r.service.store(r.turn, r.root, one.saved)
		default:
			r.service.bodies.free(len(one.saved))
		}
	}
	r.items = slices.Delete(r.items, 0, r.taken)
	r.ready -= r.taken
	r.taken, r.gap = 0, false
	r.lost = r.lost || !kept
}

func (r *record) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	for _, one := range r.items {
		if one.name != "" {
			r.service.bodies.free(len(one.saved))
		}
	}
	r.items, r.ready, r.taken = nil, 0, 0
}

// recorded knows which values a trace has, so that later steps only refer to
// them. A long turn sends nearly the same messages with every request.
type recorded struct {
	// values are in the pools of the context engine, others in the pools of the
	// requests. Readers of the previous engine only know the first ones.
	values, others map[string]bool
	lists          map[string]*chain
	metadata       string
}

func newRecorded() *recorded {
	return &recorded{values: map[string]bool{}, others: map[string]bool{}, lists: map[string]*chain{}}
}

// chain is the last list of its kind: the nodes it consists of and its values.
type chain struct {
	nodes []node
	refs  []string
}

type node struct {
	length int
	ref    string
}

// value returns the name of a value. The pool gets it when it is new.
func (r *recorded) value(pool *js.Object, value any, request bool) string {
	raw := js.Stringify(value)
	ref := refOf(raw)
	if r.values[ref] || request && r.others[ref] {
		return ref
	}
	if request {
		r.others[ref] = true
	} else {
		r.values[ref] = true
	}
	pool.Set(ref, value)
	return ref
}

// list returns the name of a list. It continues the longest part that it shares
// with the one before.
func (r *recorded) list(pool *js.Object, kind string, values []any, request bool) string {
	refs := make([]string, len(values))
	for i, value := range values {
		refs[i] = r.value(pool, value, request)
	}
	last := r.lists[kind]
	if last == nil {
		last = &chain{}
	}
	shared := 0
	for shared < min(len(refs), len(last.refs)) && refs[shared] == last.refs[shared] {
		shared++
	}
	n := len(last.nodes)
	for n > 0 && last.nodes[n-1].length > shared {
		n--
	}
	next := &chain{nodes: slices.Clip(last.nodes[:n]), refs: refs}
	r.lists[kind] = next
	from, one := 0, js.Obj()
	if n > 0 {
		from = last.nodes[n-1].length
		one.Set("base", last.nodes[n-1].ref)
		if from == len(refs) {
			return last.nodes[n-1].ref
		}
	}
	rest := make([]any, 0, len(refs)-from)
	for _, ref := range refs[from:] {
		rest = append(rest, ref)
	}
	ref := r.value(pool, one.Set("refs", rest), request)
	next.nodes = append(next.nodes, node{len(refs), ref})
	return ref
}

// assembly records the input and the output of the context engine as
// OperationTraceRecorder.poolCeSnapshot does.
func (r *recorded) assembly(a *engine.Assembly) *js.Object {
	pool, refs, turn, withheld := js.Obj(), js.Obj(), js.Obj(), []any(nil)
	tools, _ := js.AsArray(js.AsObject(a.Input.Get("toolsConfig")).Get("tools"))
	input := a.Input.Without("messages", "toolsConfig").Set("toolCount", float64(len(tools)))
	// The parameters of the request. Readers look for them here.
	for _, name := range generationKeys {
		if a.Payload.Has(name) {
			input.Set(name, a.Payload.Get(name))
		}
	}
	given := js.Obj()
	for name, value := range input.All() {
		if js.IsUndefined(value) {
			continue
		}
		if secret(name) || !harmless(value, 0) {
			withheld = append(withheld, "contextEngine.input."+name)
			if slices.Contains(generationKeys, name) {
				// Without it the request looks like another one.
				turn.Set("inputSource", "missing")
			}
			continue
		}
		given.Set(name, value)
	}
	if !harmless(a.Messages, 0) {
		r.metadata = ""
		return js.Obj("turn", js.Obj("inputSource", "missing", "withheld", append(withheld, "contextEngine.output")))
	}
	// Only now is it sure that the trace gets the pool.
	for name, value := range given.All() {
		refs.Set(name, r.value(pool, value, false))
	}
	ce := js.Obj("inputRefs", refs, "outputRef", r.list(pool, "output", a.Messages, false))
	if pool.Len() > 0 {
		ce.Set("pool", pool)
	}
	if a.Metadata != nil && harmless(a.Metadata, 0) {
		if raw := string(js.Stringify(a.Metadata)); raw != r.metadata {
			r.metadata = raw
			ce.Set("metadata", a.Metadata)
		}
	}
	fields := js.Obj("contextEngine", ce)
	if withheld != nil {
		fields.Set("turn", turn.Set("withheld", withheld))
	}
	return fields
}

// generationKeys are MODEL_GENERATION_KEYS of @lobechat/agent-tracing, and the
// tools.
var generationKeys = []string{
	"effort", "frequency_penalty", "max_tokens", "max_completion_tokens", "parallel_tool_calls", "presence_penalty", "reasoning",
	"reasoning_effort", "response_format", "seed", "stop", "temperature", "thinking", "thinkingBudget", "thinkingLevel", "tool_choice",
	"top_k", "top_p", "tools",
}

// request records the body of a request, field by field: [name, value] or
// [name, list, "list"]. Put together again they are the same bytes. A body that
// is not written like that is kept as text.
func (r *recorded) request(llmCall string, body []byte) *js.Object {
	entry, pool := js.Obj(), js.Obj()
	parsed, err := js.Parse(string(body))
	content := js.AsObject(parsed)
	switch {
	case err != nil || content == nil:
		entry.Set("raw", js.DecodeUTF8(body))
	case !harmless(content, 0):
		entry.Set("withheld", true)
	case string(js.Stringify(content)) != string(body):
		entry.Set("raw", js.DecodeUTF8(body))
	default:
		fields := []any{}
		for name, value := range content.All() {
			if items, ok := js.AsArray(value); ok && len(items) > 1 {
				fields = append(fields, []any{name, r.list(pool, "request."+name, items, true), "list"})
			} else {
				fields = append(fields, []any{name, r.value(pool, value, true)})
			}
		}
		entry.Set("fields", fields)
	}
	turn := js.Obj("requests", js.Obj(llmCall, entry))
	if pool.Len() > 0 {
		turn.Set("pool", pool)
	}
	return js.Obj("turn", turn)
}
