// Package replay runs recorded turns through internal/agentruntime/engine and reports the
// model requests it makes. Models, tools, storage and time come from the
// recording, so nothing outside this process is involved.
package replay

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/parity/request"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

type object = *js.Object

// Kinds of requests.
const (
	turnKind    = "turn"
	closingKind = "closing"
	summaryKind = "summary"
)

// input is one recorded turn.
type input struct {
	commit, op string
	start      *agentruntimev1.StartRequest
	// first are the messages LobeHub built for the first request, if known.
	first []any
	// snapshots holds nil for an answer that has none.
	snapshots  map[string]object
	iterations []*iteration
	// earlier are results of calls that history already holds.
	earlier     []*result
	interrupted bool
	// single is passed on to the conversion of each request.
	single object
	names  string
	lacks  []string
	// fresh is set when the first request is left to the engine.
	fresh bool
}

// iteration is one step that asks the model, with what followed from it.
type iteration struct {
	at      string
	step    int
	kind    string
	answer  string
	time    int64
	before  []*agentruntimev1.SignalRequest
	calls   []*call
	results []*result
	revoked map[string]bool
	// changes are those of several results as the host merged them.
	changes     object
	user, group string
	lacks       []string

	// used counts the calls the engine made.
	used int
}

// call is one recorded model request. failure may come with the part of the
// answer that arrived before it.
type call struct {
	at          string
	completion  *modelruntime.Completion
	failure     *modelruntime.Failure
	route       any
	session     any
	lacks       []string
	unsupported string
}

// result is what became of a call that the model asked for.
type result struct {
	at        string
	call, row string
	content   *string
	deferred  *agentruntimev1.Deferred
	result    *agentruntimev1.ToolResult
	lacks     []string

	// opened is set once the engine gave the call a row, ran once it asked for
	// the result.
	opened, ran bool
}

// unsupportedError is a recording that this version cannot replay.
type unsupportedError struct{ what string }

func (e *unsupportedError) Error() string { return e.what }

type reader struct{ blobs string }

func parseInput(line, blobs string) (*input, error) {
	value, err := js.Parse(strings.ToValidUTF8(line, "\uFFFD"))
	if err != nil {
		// The error of the parser quotes the line.
		return nil, errors.New("not valid JSON")
	}
	root := obj(value)
	if root == nil {
		return nil, errors.New("not an object")
	}
	in := &input{commit: js.AsString(root.Get("commit")), op: js.AsString(root.Get("op")), interrupted: root.Get("interrupted") == true}
	if !request.ValidOp(in.op) {
		in.op = ""
		return in, errors.New("op is missing or cannot be part of a URL")
	}
	if root.Get("v") != 1.0 {
		return in, errors.New("the version of the input is not 1")
	}
	if err := known(root, "v", "commit", "version", "op", "start", "snapshots", "iterations", "toolResults", "interrupted", "env", "assets", "modelsDev"); err != nil {
		return in, err
	}
	r := reader{blobs}
	// Blobs are searched as well. The parts that use them report missing ones.
	if found := findCredential(r.unfold(root, "", new([]string)), "", false); found != "" {
		return in, fmt.Errorf("%s holds a credential; remove it from the input", found)
	}
	in.single = js.Obj()
	for _, key := range []string{"version", "env", "assets", "modelsDev"} {
		if root.Has(key) {
			in.single.Set(key, root.Get(key))
		}
	}
	in.names = js.AsString(obj(root.Get("env")).Get("TOOL_NAME_MAX_LENGTH"))
	if err := r.start(in, obj(r.unfold(root.Get("start"), "start", &in.lacks))); err != nil {
		return in, err
	}
	in.snapshots = map[string]object{}
	for id, snapshot := range obj(r.unfold(root.Get("snapshots"), "snapshots", &in.lacks)).All() {
		if in.snapshots[id] = obj(snapshot); snapshot != nil && obj(snapshot) == nil {
			return in, fmt.Errorf("snapshots.%s is neither an object nor null", id)
		}
	}
	if in.earlier, err = r.results(root.Get("toolResults"), "toolResults"); err != nil {
		return in, err
	}
	iterations, _ := js.AsArray(root.Get("iterations"))
	if len(iterations) == 0 {
		return in, errors.New("iterations is missing or empty")
	}
	for i, item := range iterations {
		one, err := r.iteration(item, fmt.Sprintf("iterations[%d]", i))
		if err != nil {
			return in, err
		}
		if len(one.calls) == 0 && len(one.before) == 0 && i < len(iterations)-1 {
			return in, fmt.Errorf("%s has neither calls nor signals", one.at)
		}
		in.iterations = append(in.iterations, one)
	}
	if id := in.start.GetAssistantMessageId(); id != "" {
		for _, one := range in.iterations {
			if one.kind != summaryKind && len(one.calls) > 0 {
				if one.answer != "" && one.answer != id {
					return in, fmt.Errorf("start.assistantMessageId is %s, but %s has %s", id, one.at, one.answer)
				}
				break
			}
		}
	}
	return in, nil
}

// leaveFirstRequest makes the start one of a turn whose first request LobeHub
// Server leaves to the engine: everything was collected just now.
//
// The materials then also say that the host has to be asked before each request
// for something that changes by itself. A recording has nothing of that kind, or
// the engine would never ask, and nobody would see whether it asks too early.
func (in *input) leaveFirstRequest() {
	in.fresh = true
	if in.start.Context == nil {
		in.start.Context = &agentruntimev1.TurnContext{}
	}
	in.start.Context.Fresh = true
	value, _ := js.Parse(in.start.Context.MaterialsJson)
	materials := obj(value)
	if materials == nil || materials.Has("lookup") || materials.Has("live") {
		return
	}
	in.start.Context.MaterialsJson = string(js.Stringify(materials.With(
		"lookup", js.Obj(), "live", js.Obj("always", []any{"additionalContexts"}, "variables", []any{}))))
}

// opens reports whether the first request of the model is the one that the start
// was made for. After a decision, a message or a summary it is another one.
func (in *input) opens() bool {
	first := in.iterations[0]
	return in.start.GetCause() == nil && len(first.before) == 0 && first.kind != summaryKind
}

func (r reader) start(in *input, from object) error {
	if from == nil {
		return errors.New("start is missing")
	}
	in.start = &agentruntimev1.StartRequest{}
	if err := decode(from, in.start, "start"); err != nil {
		return err
	}
	if in.start.TurnId == "" {
		in.start.TurnId = in.op
	}
	if in.start.TurnId != in.op {
		return errors.New("start.turnId is not op")
	}
	if text := in.start.GetContext().GetFirstMessagesJson(); text != "" {
		// The engine would send these. Here they are what it has to arrive at.
		first, err := js.Parse(text)
		list, ok := js.AsArray(first)
		if err != nil || !ok {
			return errors.New("start.context.firstMessagesJson is not a list")
		}
		in.first, in.start.Context.FirstMessagesJson = list, ""
	}
	if route := in.start.GetRoute(); route.GetProvider() == "lobehub" && route.GetModel() == "auto" {
		// The engine is told the model that Auto picked. What the model gets, its
		// own reasoning included, follows from that one.
		in.lacks = append(in.lacks, "start.route.model that Auto picked, with start.context.materialsJson.model.requested")
	}
	if set := in.start.GetToolset(); set.GetCatalogJson() != "" && set.GetCatalogHash() == "" {
		sum := sha256.Sum256([]byte(set.GetCatalogJson()))
		set.CatalogHash = hex.EncodeToString(sum[:])
	}
	return nil
}

func (r reader) iteration(value any, at string) (*iteration, error) {
	from := obj(value)
	if from == nil {
		return nil, fmt.Errorf("%s is not an object", at)
	}
	if err := known(from, "step", "kind", "assistantMessageId", "at", "before", "calls", "toolResults", "contextChanges", "revokedSources", "userMessageId", "messageGroupId"); err != nil {
		return nil, fmt.Errorf("%s: %w", at, err)
	}
	out := &iteration{
		at: at, step: -1, kind: js.AsString(from.Get("kind")), answer: js.AsString(from.Get("assistantMessageId")),
		user: js.AsString(from.Get("userMessageId")), group: js.AsString(from.Get("messageGroupId")),
	}
	switch out.kind {
	case "", turnKind, closingKind, summaryKind:
	default:
		return nil, &unsupportedError{fmt.Sprintf("%s.kind %q", at, out.kind)}
	}
	if step, ok := from.Get("step").(float64); ok {
		out.step = int(step)
	}
	if millis, ok := from.Get("at").(float64); ok && millis > 0 {
		out.time = int64(millis)
	} else {
		out.lacks = append(out.lacks, at+".at")
	}
	signals, _ := js.AsArray(r.unfold(from.Get("before"), at+".before", &out.lacks))
	for i, item := range signals {
		signal, where := &agentruntimev1.SignalRequest{}, fmt.Sprintf("%s.before[%d]", at, i)
		if err := decode(item, signal, where); err != nil {
			return nil, err
		}
		if signal.GetSteer() != nil && signal.GetSteer().GetSentAtMs() == 0 {
			out.lacks = append(out.lacks, where+".steer.sentAtMs")
		}
		out.before = append(out.before, signal)
	}
	calls, _ := js.AsArray(from.Get("calls"))
	for i, item := range calls {
		one, err := r.call(item, fmt.Sprintf("%s.calls[%d]", at, i))
		if err != nil {
			return nil, err
		}
		out.calls = append(out.calls, one)
	}
	if len(calls) > 0 && out.answer == "" && out.kind != summaryKind {
		out.lacks = append(out.lacks, at+".assistantMessageId")
	}
	var err error
	if out.results, err = r.results(from.Get("toolResults"), at+".toolResults"); err != nil {
		return nil, err
	}
	if changes := from.Get("contextChanges"); !js.Nullish(changes) {
		if out.changes = obj(r.unfold(changes, at+".contextChanges", &out.lacks)); out.changes == nil {
			return nil, fmt.Errorf("%s.contextChanges is not an object", at)
		}
	}
	if sources, ok := js.AsArray(from.Get("revokedSources")); ok {
		out.revoked = map[string]bool{}
		for _, source := range sources {
			out.revoked[js.AsString(source)] = true
		}
	}
	return out, nil
}

func (r reader) call(value any, at string) (*call, error) {
	out := &call{at: at}
	from := obj(r.unfold(value, at, &out.lacks))
	if err := known(from, "answer", "error", "route", "sessionId"); err != nil {
		return nil, fmt.Errorf("%s: %w", at, err)
	}
	out.route, out.session = from.Get("route"), from.Get("sessionId")
	answer, failure := obj(from.Get("answer")), obj(from.Get("error"))
	if answer == nil && failure == nil {
		return nil, fmt.Errorf("%s has neither an answer nor an error", at)
	}
	if failure != nil {
		text := func(key string) string { return js.AsString(failure.Get(key)) }
		out.failure = &modelruntime.Failure{Type: js.ToString(js.Or(failure.Get("errorType"), "")), Name: text("name"), Message: text("message"), Detail: failure}
		if out.failure.Type == "" && out.failure.Name == "" {
			out.lacks = append(out.lacks, at+".error.errorType or name")
		}
	}
	if answer == nil {
		if failure.Has("name") {
			// An error with a name was thrown while the reply was read.
			out.completion = &modelruntime.Completion{ReportedCost: js.Undefined}
		}
		return out, nil
	}
	if err := known(answer, "content", "reasoning", "toolCalls", "finishReason", "usage", "thinking", "contentParts", "reasoningParts", "speed", "grounding", "cacheTtlSeconds", "answerFromThinking", "usageEstimated"); err != nil {
		return nil, fmt.Errorf("%s.answer: %w", at, err)
	}
	if failure == nil {
		for _, key := range []string{"content", "reasoning", "toolCalls", "finishReason", "usage"} {
			if !answer.Has(key) {
				out.lacks = append(out.lacks, at+".answer."+key)
			}
		}
	}
	c := &modelruntime.Completion{
		Content: js.AsString(answer.Get("content")), Reasoning: obj(answer.Get("reasoning")), FinishReason: js.AsString(answer.Get("finishReason")),
		Usage: obj(answer.Get("usage")), Speed: obj(answer.Get("speed")), Grounding: obj(answer.Get("grounding")), AnswerFromThinking: answer.Get("answerFromThinking") == true,
		UsageEstimated: answer.Get("usageEstimated") == true,
	}
	c.CacheSeconds, _ = answer.Get("cacheTtlSeconds").(float64)
	c.Thinking = js.AsString(js.Coalesce(answer.Get("thinking"), c.Reasoning.Get("content")))
	calls, _ := js.AsArray(answer.Get("toolCalls"))
	for i, item := range calls {
		function := obj(obj(item).Get("function"))
		_, named := function.Get("name").(string)
		_, filled := function.Get("arguments").(string)
		if !named || !filled || js.AsString(obj(item).Get("id")) == "" {
			return nil, fmt.Errorf("%s.answer.toolCalls[%d] needs id, function.name and function.arguments as the model sent them", at, i)
		}
		c.ToolCalls = append(c.ToolCalls, obj(item))
	}
	for key, into := range map[string]*[]modelruntime.Part{"contentParts": &c.ContentParts, "reasoningParts": &c.ReasoningParts} {
		parts, _ := js.AsArray(answer.Get(key))
		for i, item := range parts {
			part := modelruntime.Part{Text: js.AsString(obj(item).Get("text")), Image: js.AsString(obj(item).Get("image"))}
			if strings.HasPrefix(part.Image, "data:") {
				out.unsupported = fmt.Sprintf("%s.answer.%s[%d]: a generated image as data; give the address it was stored at", at, key, i)
			}
			*into = append(*into, part)
		}
	}
	out.completion = c
	return out, nil
}

func (r reader) results(value any, at string) (out []*result, err error) {
	items, _ := js.AsArray(value)
	for i, item := range items {
		one, err := r.result(item, fmt.Sprintf("%s[%d]", at, i))
		if err != nil {
			return nil, err
		}
		out = append(out, one)
	}
	return out, nil
}

func (r reader) result(value any, at string) (*result, error) {
	out := &result{at: at}
	from := obj(r.unfold(value, at, &out.lacks))
	if err := known(from, "step", "toolCallId", "messageId", "content", "pluginState", "error", "success", "stop", "metadata", "contextChanges", "deferred"); err != nil {
		return nil, fmt.Errorf("%s: %w", at, err)
	}
	if out.call = js.AsString(from.Get("toolCallId")); out.call == "" {
		return nil, fmt.Errorf("%s.toolCallId is missing", at)
	}
	out.row = js.AsString(from.Get("messageId"))
	if content, ok := from.Get("content").(string); ok {
		content = js.WellFormed(content)
		out.content = &content
	}
	if from.Has("deferred") {
		out.deferred = &agentruntimev1.Deferred{}
		return out, decode(from.Get("deferred"), out.deferred, at+".deferred")
	}
	// These only matter for a call that runs. One that the engine answers
	// itself needs no result.
	for _, key := range []string{"content", "success"} {
		if !from.Has(key) {
			out.lacks = append(out.lacks, at+"."+key)
		}
	}
	out.result = &agentruntimev1.ToolResult{Content: js.WellFormed(js.AsString(from.Get("content"))), Success: from.Get("success") == true, Stop: from.Get("stop") == true}
	for key, into := range map[string]*string{
		"pluginState": &out.result.StateJson, "error": &out.result.ErrorJson, "metadata": &out.result.MetadataJson, "contextChanges": &out.result.MaterialsPatchJson,
	} {
		value := from.Get(key)
		if js.Nullish(value) {
			continue
		}
		if list, ok := js.AsArray(value); ok && len(list) == 0 && key == "contextChanges" {
			continue
		}
		if (key == "metadata" || key == "contextChanges") && obj(value) == nil {
			return nil, fmt.Errorf("%s.%s is not an object", at, key)
		}
		*into = string(js.Stringify(value))
	}
	return out, nil
}

// known refuses fields that would be ignored.
func known(from object, names ...string) error {
	allowed := map[string]bool{}
	for _, name := range names {
		allowed[name] = true
	}
	for key := range from.All() {
		if !allowed[key] {
			return fmt.Errorf("unknown field %q", key)
		}
	}
	return nil
}

// unfold puts the text of blobs in the place of their references.
func (r reader) unfold(value any, at string, lacks *[]string) any {
	if items, ok := js.AsArray(value); ok {
		next := make([]any, len(items))
		for i, item := range items {
			next[i] = r.unfold(item, fmt.Sprintf("%s[%d]", at, i), lacks)
		}
		return next
	}
	from := obj(value)
	if from == nil {
		return value
	}
	if name, ok := from.Get("blob").(string); ok && len(name) == 64 && (from.Len() == 1 || from.Len() == 2 && from.Get("json") == true) {
		data := request.ReadBlob(r.blobs, name)
		if data == nil {
			*lacks = append(*lacks, at+": blob "+name)
			return ""
		}
		if from.Get("json") != true {
			return string(data)
		}
		parsed, err := js.Parse(string(data))
		if err != nil {
			*lacks = append(*lacks, at+": blob "+name+" is not JSON")
			return nil
		}
		return parsed
	}
	next := js.Obj()
	for key, child := range from.All() {
		next.Set(key, r.unfold(child, at+"."+key, lacks))
	}
	return next
}

// decode reads protobuf JSON. Fields that hold JSON as text may be given as
// plain values. An error names the field but not its value, which can be the
// text of a conversation.
func decode(value any, into proto.Message, at string) error {
	from := textual(value)
	if protojson.Unmarshal(js.Stringify(from), into) == nil {
		return nil
	}
	fits := func(value any) bool {
		return protojson.Unmarshal(js.Stringify(value), into.ProtoReflect().New().Interface()) == nil
	}
	return errors.New(misfit(from, at, func(value any) any { return value }, fits) + " does not fit the contract")
}

// misfit returns the path of the innermost value that is refused when it is
// the only one. within puts a value back to where it was.
func misfit(value any, at string, within func(any) any, fits func(any) bool) string {
	if items, ok := js.AsArray(value); ok {
		// Not even an empty list belongs here.
		if !fits(within([]any{})) {
			return at
		}
		for i, item := range items {
			alone := func(value any) any { return within([]any{value}) }
			if !fits(alone(item)) {
				return misfit(item, fmt.Sprintf("%s[%d]", at, i), alone, fits)
			}
		}
		return at
	}
	if obj(value) != nil && !fits(within(js.Obj())) {
		return at
	}
	for key, item := range obj(value).All() {
		alone := func(value any) any { return within(js.Obj(key, value)) }
		if !fits(alone(item)) {
			return misfit(item, at+"."+key, alone, fits)
		}
	}
	return at
}

func textual(value any) any {
	if items, ok := js.AsArray(value); ok {
		next := make([]any, len(items))
		for i, item := range items {
			next[i] = textual(item)
		}
		return next
	}
	// LobeHub sends a text that was cut within an emoji like this as well.
	if text, ok := value.(string); ok {
		return js.WellFormed(text)
	}
	from := obj(value)
	if from == nil {
		return value
	}
	text := func(value any) any {
		if _, ok := js.AsArray(value); ok || obj(value) != nil {
			return string(js.Stringify(value))
		}
		return textual(value)
	}
	next := js.Obj()
	for key, child := range from.All() {
		switch {
		case key == "snapshotsJson":
			all := js.Obj()
			for id, one := range obj(child).All() {
				all.Set(id, text(one))
			}
			next.Set(key, all)
		case strings.HasSuffix(key, "Json"):
			next.Set(key, text(child))
		default:
			next.Set(key, textual(child))
		}
	}
	return next
}

// toolSchema matches the parameters of a tool where an input describes tools:
// in a manifest and in a definition the model gets.
var toolSchema = regexp.MustCompile(`(\bmanifestJson|\b(catalogJson|deferredManifests)\..+)\.api\[\d+\]\.parameters$|\bdefinitions(Json)?\[\d+\]\.function\.parameters$`)

// findCredential reports the path of a credential. A route must not have one in
// any form. Elsewhere the schema of a tool may describe a field of that name
// and give an example: all of a schema is shown to the model.
func findCredential(value any, at string, route bool) string {
	if items, ok := js.AsArray(value); ok {
		for i, item := range items {
			if found := findCredential(item, fmt.Sprintf("%s[%d]", at, i), route); found != "" {
				return found
			}
		}
		return ""
	}
	for key, child := range obj(value).All() {
		path := strings.TrimPrefix(at+"."+key, ".")
		inside := route || key == "route" || key == "fallbacks" || key == "summaryRoute"
		if !inside && toolSchema.MatchString(path) {
			continue
		}
		if text, ok := child.(string); ok && strings.HasSuffix(key, "Json") {
			child, _ = js.Parse(text)
		}
		text, _ := child.(string)
		if request.IsCredential(key) && (text != "" || inside && js.Truthy(child)) || inside && key == "credential" && js.Truthy(child) {
			return path
		}
		if found := findCredential(child, path, inside); found != "" {
			return found
		}
	}
	return ""
}

func obj(value any) object { return js.AsObject(value) }
