package engine

import (
	"encoding/json"
	"errors"
	"fmt"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

type object = *js.Object

func obj(value any) object { return js.AsObject(value) }

func list(value any) []any { items, _ := js.AsArray(value); return items }

func str(value any) string { return js.AsString(value) }

// plan is what a turn runs on: the request that started it, with the changes
// that arrived since.
type plan struct {
	start *agentruntimev1.StartRequest
	// materials are the facts LobeHub read for the context and the rules, by
	// name. See materials in the README.
	materials object
	// tools is the operation's tool set as the rules read it.
	tools object
	// known are the tools a call may name, by identifier.
	known map[string]*agentruntimev1.Tool
	// repeatable are the APIs of each tool that may run a second time.
	repeatable map[string][]string
	route      *agentruntimev1.ModelRoute
	// approval holds the rules for calls that need a person.
	approval *agentruntimev1.Approval
	device   *agentruntimev1.Device
}

// A change of the plan that has to survive the worker.
type amendment struct {
	Materials object                     `json:"materials,omitempty"`
	Route     *agentruntimev1.ModelRoute `json:"route,omitempty"`
	// Definitions replace the ones offered at the start, also when there are none.
	Definitions js.Array `json:"definitions,omitzero"`
	// Approval is what a person set for later calls when they allowed one.
	Approval *agentruntimev1.Approval `json:"approval,omitempty"`
	// Model waits for the next request.
	Model *otherModel `json:"model,omitempty"`
}

// otherModel is a model that somebody chose for the rest of the turn.
type otherModel struct {
	Route       *agentruntimev1.ModelRoute `json:"route"`
	Definitions js.Array                   `json:"definitions,omitzero"`
	Materials   object                     `json:"materials,omitempty"`
}

func parseObject(text, what string) (object, error) {
	if text == "" {
		return js.Obj(), nil
	}
	value, err := js.Parse(text)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", what, err)
	}
	if obj(value) == nil {
		return nil, errors.New(what + " is not an object")
	}
	return obj(value), nil
}

// merge replaces materials by name. The context input is itself merged by name.
func merge(into, patch object) object {
	next := into.Clone()
	for name, value := range patch.All() {
		if name == "input" {
			value = obj(into.Get(name)).Clone().Assign(obj(value))
		}
		next.Set(name, value)
	}
	return next
}

// picked is the device the model chose while the turn ran, or nil.
func (p *plan) picked() object { return obj(p.materials.Get("device")) }

// tellDevice puts the device into what the model is told of the run, in the
// order LobeHub writes it.
func (p *plan) tellDevice() {
	replay := obj(p.input().Get("contextReplay"))
	told := obj(replay.Get("runtimeContext"))
	if told == nil {
		return
	}
	next := js.Obj()
	if told.Has("environment") {
		next.Set("environment", told.Get("environment"))
	}
	next.Set("deviceId", p.device.GetId()).Assign(told.Without("deviceId"))
	p.materials.Set("input", p.input().With("contextReplay", replay.With("runtimeContext", next)))
}

// renewed is a start as if the turn began with next. The conversation and what
// is not in next stay.
func renewed(start *agentruntimev1.StartRequest, next *agentruntimev1.Plan) *agentruntimev1.StartRequest {
	out := proto.CloneOf(start)
	out.Toolset, out.Route, out.Fallbacks, out.Compression = next.GetToolset(), next.GetRoute(), nil, next.GetCompression()
	if out.Context == nil {
		out.Context = &agentruntimev1.TurnContext{}
	}
	out.Context.MaterialsJson = next.GetMaterialsJson()
	if out.Limits == nil {
		out.Limits = &agentruntimev1.TurnLimits{}
	}
	out.Limits.MaxSteps, out.Limits.MaxLlmCalls, out.Limits.ResultMaxLength = next.GetMaxSteps(), next.GetMaxLlmCalls(), next.GetResultMaxLength()
	return out
}

func newPlan(start *agentruntimev1.StartRequest, catalog object, change *amendment) (*plan, error) {
	p := &plan{start: start, route: start.GetRoute(), known: map[string]*agentruntimev1.Tool{}, repeatable: map[string][]string{}}
	var err error
	if p.materials, err = parseObject(start.GetContext().GetMaterialsJson(), "materials"); err != nil {
		return nil, err
	}
	p.materials = merge(p.materials, change.Materials)
	if change.Route != nil {
		p.route = change.Route
	}
	if p.approval = start.GetApproval(); change.Approval != nil {
		p.approval = change.Approval
	}
	p.device = start.GetToolset().GetDevice()
	if picked := p.picked(); picked != nil {
		p.device = &agentruntimev1.Device{Id: str(picked.Get("id")), WorkingDirectory: str(obj(picked.Get("systemInfo")).Get("workingDirectory"))}
		p.tellDevice()
	}
	set := start.GetToolset()
	definitions := any([]any{})
	if set.GetDefinitionsJson() != "" {
		if definitions, err = js.Parse(set.GetDefinitionsJson()); err != nil {
			return nil, fmt.Errorf("tool definitions: %w", err)
		}
	}
	if change.Definitions != nil {
		definitions = []any(change.Definitions)
	}
	for _, tool := range set.GetRepeatable() {
		p.repeatable[tool.GetIdentifier()] = tool.GetApis()
	}
	manifests, sources, executors := js.Obj(), js.Obj(), js.Obj()
	enabled := []any{}
	for _, id := range set.GetEnabledIds() {
		enabled = append(enabled, id)
	}
	for _, tool := range set.GetTools() {
		id := tool.GetIdentifier()
		p.known[id] = tool
		manifest := obj(catalog.Get(id))
		if tool.GetManifestJson() != "" {
			if manifest, err = parseObject(tool.GetManifestJson(), "manifest of "+id); err != nil {
				return nil, err
			}
		}
		if manifest == nil {
			return nil, fmt.Errorf("tool %s has no manifest", id)
		}
		manifests.Set(id, manifest)
		if tool.GetSource() != "" {
			sources.Set(id, tool.GetSource())
		}
		if tool.GetExecutor() != "" {
			executors.Set(id, tool.GetExecutor())
		}
	}
	p.tools = js.Obj("tools", definitions, "enabledToolIds", enabled, "manifestMap", manifests, "sourceMap", sources, "executorMap", executors)
	if deferred := obj(p.materials.Get("deferredManifests")); deferred != nil {
		p.tools.Set("deferredManifestMap", deferred)
	}
	return p, nil
}

func (p *plan) input() object { return obj(p.materials.Get("input")) }

// selected is the model a person selected when another one serves the turn, as
// with Auto, or nil.
func (p *plan) selected() object { return obj(obj(p.materials.Get("model")).Get("requested")) }

func (p *plan) policy() *agentruntime.Policy {
	approval, more := p.approval, obj(p.materials.Get("policy"))
	allow := make([]any, len(approval.GetAllowList()))
	for i, name := range approval.GetAllowList() {
		allow[i] = name
	}
	out := &agentruntime.Policy{
		Intervention:     js.Obj("approvalMode", approval.GetMode(), "allowList", allow, "unattended", approval.GetUnattended()),
		WorkingDirectory: str(more.Get("workingDirectory")), // The one set for the agent, not the one of its device.
		HoldEmail:        more.Get("holdEmail") == true,
		WidgetGrants:     list(more.Get("widgetGrants")),
		Renamed:          obj(p.input().Get("renamedTools")),
		Manifests:        obj(p.tools.Get("manifestMap")),
	}
	if approval.BlacklistJson != nil {
		value, _ := js.Parse(approval.GetBlacklistJson())
		out.Blacklist = append([]any{}, list(value)...)
	}
	for _, widget := range list(more.Get("widgets")) {
		if out.Widgets == nil {
			out.Widgets = map[agentruntime.DryRun]object{}
		}
		out.Widgets[agentruntime.DryRun{Widget: str(obj(widget).Get("widget")), Version: str(obj(widget).Get("version"))}] = obj(widget)
	}
	return out
}

// alone is set when nobody can answer a question.
func (p *plan) alone() bool {
	return p.approval.GetMode() == "headless" || p.approval.GetUnattended()
}

// allowed are the only tools this run may use, or nil.
func (p *plan) allowed() []string {
	names, ok := js.AsArray(p.materials.Get("allowedToolNames"))
	if !ok {
		return nil
	}
	out := make([]string, 0, len(names))
	for _, name := range names {
		out = append(out, str(name))
	}
	return out
}

func rawOf(value any) json.RawMessage {
	if js.Nullish(value) {
		return nil
	}
	if o, ok := value.(object); ok && o == nil {
		return nil
	}
	return js.Stringify(value)
}
