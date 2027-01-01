package agentruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	channelTool     = "lobe-channel"
	localSystemTool = "lobe-local-system"
)

// ToolChoice is what decides which tools a request offers.
type ToolChoice struct {
	// Set is the operation's tool set.
	Set *js.Object
	// Activated are the tools that joined it since, in order.
	Activated []any
	// Device adds the tools of the user's device, for a run whose plan leaves
	// open where they go.
	Device bool
	// Allowed limits the names; nil allows all.
	Allowed []string
	// Finishing offers nothing, because the run has to end.
	Finishing bool
	// Alone is set when nobody can answer, which takes away the tools that
	// always wait for a person.
	Alone bool
	// Restricted has the instructions of tools without those APIs: "apis" are
	// the ones left, "alone" and "channel" the texts without and with a channel
	// that can ask for credentials.
	Restricted *js.Object
}

// ToolOffer is what one request offers.
type ToolOffer struct {
	Tools []any
	// Enabled are the identifiers of the offered tools.
	Enabled []any
	// Manifests has every tool a call may name; Prompt those the model reads
	// about, with only the APIs it is offered.
	Manifests, Prompt *js.Object
	// Sources says where the tools come from, by identifier.
	Sources *js.Object
	// Discovery lists the tools the model can still activate, or is nil.
	Discovery *js.Object
}

// Names are the function names the model is given.
func (o *ToolOffer) Names() []string {
	names := make([]string, len(o.Tools))
	for i, tool := range o.Tools {
		names[i] = js.AsString(get(tool, "function", "name"))
	}
	return names
}

// Offer picks the tools of a request.
func (t ToolNames) Offer(c ToolChoice) *ToolOffer {
	offer := t.offer(c, c.Allowed)
	if c.Alone {
		names := []string{}
		waiting := map[string]bool{}
		for id, manifest := range offer.Manifests.All() {
			for _, api := range array(get(manifest, "api")) {
				if get(api, "humanIntervention") == "always" {
					waiting[t.generate(id, get(api, "name"), manifest)] = true
				}
			}
		}
		all := offer.Names()
		for _, name := range all {
			if !waiting[name] {
				names = append(names, name)
			}
		}
		if len(names) < len(all) {
			offer = t.offer(c, names)
			offer.explain(c.Restricted)
		}
	}
	if include(offer.Enabled, activatorTool) {
		offer.Discovery = discoverable(c.Set)
	}
	return offer
}

func (t ToolNames) offer(c ToolChoice, allowed []string) *ToolOffer {
	manifests, deferred := js.AsObject(c.Set.Get("manifestMap")), js.AsObject(c.Set.Get("deferredManifestMap"))
	offer := &ToolOffer{Manifests: js.Obj(), Prompt: js.Obj(), Enabled: slices.Clone(array(c.Set.Get("enabledToolIds"))), Sources: js.AsObject(c.Set.Get("sourceMap")).Clone()}
	tools := slices.Clone(array(c.Set.Get("tools")))
	for _, id := range offer.Enabled {
		if manifest := manifests.Get(js.String(id)); js.Truthy(manifest) {
			offer.Manifests.Set(js.String(id), manifest)
		}
	}
	activated := c.Activated
	local := js.AsObject(manifests.Get(localSystemTool))
	if c.Device && local != nil && !include(offer.Enabled, local.Get("identifier")) {
		activated = append(slices.Clone(activated), js.Obj("id", local.Get("identifier"), "manifest", local, "source", "device"))
	}
	for _, activation := range activated {
		id := js.String(get(activation, "id"))
		present, late := js.AsObject(offer.Manifests.Get(id)), js.AsObject(deferred.Get(id))
		if present != nil && (late == nil || late == present) {
			continue
		}
		manifest := late
		if manifest == nil {
			manifest = js.AsObject(get(activation, "manifest"))
		}
		if manifest == nil {
			continue
		}
		offer.Manifests.Set(id, manifest)
		offer.Enabled = append(offer.Enabled, id)
		tools = append(tools, t.functions(manifest)...)
		if js.Truthy(get(activation, "source")) && !js.Truthy(offer.Sources.Get(id)) {
			offer.Sources.Set(id, "builtin")
		}
	}

	offer.Prompt = offer.Manifests
	if allowed != nil {
		offer.Prompt = js.Obj()
		for id, manifest := range offer.Manifests.All() {
			all := array(get(manifest, "api"))
			api := slices.DeleteFunc(slices.Clone(all), func(api any) bool {
				return !slices.Contains(allowed, t.generate(id, get(api, "name"), manifest))
			})
			switch {
			case len(api) == 0:
			case len(api) < len(all):
				offer.Prompt.Set(id, js.AsObject(manifest).With("api", api, "systemRole", narrowed(js.AsObject(manifest), api)))
			default:
				offer.Prompt.Set(id, manifest)
			}
		}
	}
	if c.Finishing {
		offer.Prompt, offer.Enabled = js.Obj(), nil
		return offer
	}
	seen := map[string]bool{}
	for _, tool := range tools {
		name := js.String(get(tool, "function", "name"))
		if seen[name] || allowed != nil && !slices.Contains(allowed, name) {
			continue
		}
		seen[name] = true
		offer.Tools = append(offer.Tools, tool)
	}
	var enabled []any
	for _, id := range offer.Enabled {
		if !include(enabled, id) && (allowed == nil || js.Truthy(offer.Prompt.Get(js.String(id)))) {
			enabled = append(enabled, id)
		}
	}
	offer.Enabled = enabled
	return offer
}

// functions are the tools of a manifest as a model is told about them.
func (t ToolNames) functions(manifest *js.Object) []any {
	var tools []any
	for _, api := range array(manifest.Get("api")) {
		parameters := js.AsObject(get(api, "parameters"))
		if _, ok := js.AsArray(parameters.Get("required")); !ok && parameters.Get("type") == "object" {
			parameters = parameters.With("required", []any{})
		}
		function := js.Obj("description", get(api, "description"),
			"name", t.generate(js.String(manifest.Get("identifier")), get(api, "name"), manifest), "parameters", js.Undefined)
		if parameters != nil {
			function.Set("parameters", parameters)
		}
		tools = append(tools, js.Obj("function", function, "type", "function"))
	}
	return tools
}

func narrowed(manifest *js.Object, offered []any) any {
	role := manifest.Get("systemRole")
	if !js.Truthy(role) {
		return role
	}
	var missing []string
	for _, api := range array(manifest.Get("api")) {
		if find(offered, "name", get(api, "name")) == nil {
			missing = append(missing, "`"+js.String(get(api, "name"))+"`")
		}
	}
	return js.String(role) + "\n\n<unavailable_apis>Not available in this run: " + strings.Join(missing, ", ") +
		". Do not call them or tell the user to use them; skip any instruction above that needs them.</unavailable_apis>"
}

// explain replaces the instructions of tools that lost exactly the APIs that
// wait for a person.
func (o *ToolOffer) explain(restricted *js.Object) {
	key := "alone"
	if find(array(get(o.Prompt.Get(channelTool), "api")), "name", "requestCredential") != nil {
		key = "channel"
	}
	for id, own := range restricted.All() {
		manifest := js.AsObject(o.Prompt.Get(id))
		api, kept := array(manifest.Get("api")), array(get(own, "apis"))
		if manifest == nil || len(api) == len(array(get(o.Manifests.Get(id), "api"))) || len(api) != len(kept) ||
			slices.ContainsFunc(api, func(api any) bool { return !include(kept, get(api, "name")) }) {
			continue
		}
		o.Prompt = o.Prompt.With(id, manifest.With("systemRole", get(own, key)))
	}
}

func discoverable(set *js.Object) *js.Object {
	enabled := array(set.Get("enabledToolIds"))
	if !include(enabled, activatorTool) {
		return nil
	}
	var tools []any
	for id, manifest := range js.AsObject(set.Get("manifestMap")).All() {
		if include(enabled, id) {
			continue
		}
		tools = append(tools, js.Obj("description", js.Or(get(manifest, "meta", "description"), ""), "identifier", id,
			"name", js.Or(get(manifest, "meta", "title"), id)))
	}
	if tools == nil {
		return nil
	}
	return js.Obj("availableTools", tools)
}
