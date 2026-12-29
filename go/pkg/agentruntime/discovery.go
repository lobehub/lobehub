package agentruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// The place in a tool result's state where a file tool of a device reports the
// agent files it found in a directory that is new to the run.
const discoveryKey = "agentFileDiscovery"

const maxInstructionText = 32_000

// Discoveries remembers which agent files the calls of one batch have shown.
// The zero value has shown nothing.
type Discoveries struct{ paths, skills map[string]bool }

func isDiscovery(value any, files string) bool {
	_, device := get(value, "deviceId").(string)
	_, dirs := js.AsArray(get(value, "dirs"))
	_, instructions := js.AsArray(get(value, files))
	_, skills := js.AsArray(get(value, "skills"))
	return device && dirs && instructions && skills
}

func unseen(items []any, seen map[string]bool, keyOf func(any) string) []any {
	fresh := []any{}
	for _, item := range items {
		if key := keyOf(item); !seen[key] {
			seen[key] = true
			fresh = append(fresh, item)
		}
	}
	return fresh
}

func skillKey(skill any) string { return js.ToLower(js.AsString(get(skill, "name"))) }

// Show puts the agent files a result reports at the head of its text, and
// keeps only their paths in its state. A failed or blocked result shows none.
// SkillsTool tells whether the run can activate skills.
func (d *Discoveries) Show(result *js.Object, blocked, skillsTool bool) *js.Object {
	found := get(result, "state", discoveryKey)
	if !isDiscovery(found, "instructions") {
		return result
	}
	state := js.AsObject(result.Get("state")).Without(discoveryKey)
	dirs := array(get(found, "dirs"))
	if !js.Truthy(result.Get("success")) || blocked || len(dirs) == 0 {
		return result.With("state", state)
	}
	if d.paths == nil {
		d.paths, d.skills = map[string]bool{}, map[string]bool{}
	}
	instructions := unseen(array(get(found, "instructions")), d.paths, func(item any) string { return js.AsString(get(item, "path")) })
	skills := unseen(array(get(found, "skills")), d.skills, skillKey)
	paths := []any{}
	for _, item := range instructions {
		paths = append(paths, get(item, "path"))
	}
	state.Set(discoveryKey, js.Obj("deviceId", get(found, "deviceId"), "dirs", dirs, "instructionPaths", paths, "skills", skills))
	if len(instructions) == 0 && len(skills) == 0 {
		return result.With("state", state)
	}
	content := renderDiscovery(instructions, skills, skillsTool)
	if own := js.AsString(result.Get("content")); own != "" {
		content += "\n\n" + own
	}
	return result.With("content", content, "state", state)
}

func renderDiscovery(instructions, skills []any, skillsTool bool) string {
	parts := []string{
		"<agent_files_discovered>",
		"This directory has agent files the run had not loaded yet. Follow these instructions for work under their directory, together with the ones you started with; the more specific file wins where they disagree.",
	}
	// Files come from the root down. The last is the most specific, so it takes
	// its share of the space first.
	shown := make([]int, len(instructions))
	room := maxInstructionText
	for i, item := range slices.Backward(instructions) {
		shown[i] = min(js.Units(js.AsString(get(item, "content"))), room)
		room -= shown[i]
	}
	quote := func(value any) string { return strings.ReplaceAll(js.AsString(value), `"`, "&quot;") }
	for i, item := range instructions {
		content, path := js.AsString(get(item, "content")), js.AsString(get(item, "path"))
		note := ""
		if shown[i] < js.Units(content) {
			note = "\n[Truncated to fit this tool result. Read " + path + " for the rest.]"
		}
		parts = append(parts, `<project_instructions source="`+quote(get(item, "source"))+`" path="`+quote(path)+"\">\n"+js.Head(content, shown[i])+note+"\n</project_instructions>")
	}
	if len(skills) > 0 {
		if skillsTool {
			parts = append(parts, "Skills available under this directory (load one with activateSkill by name, or read its SKILL.md):")
		} else {
			parts = append(parts, "Skills available under this directory (to use one, read its SKILL.md and follow it):")
		}
		for _, skill := range skills {
			parts = append(parts, text("- ", get(skill, "name"), ": ", get(skill, "description"), " (", get(skill, "location"), ")"))
		}
	}
	return strings.Join(append(parts, "</agent_files_discovered>"), "\n")
}

// mergeDiscovery adds a result's record to the run's. Files of another device
// replace it.
func mergeDiscovery(current, next *js.Object) *js.Object {
	if current == nil || current.Get("deviceId") != next.Get("deviceId") {
		return next
	}
	union := func(key string) []any {
		out := []any{}
		for _, item := range slices.Concat(array(current.Get(key)), array(next.Get(key))) {
			if !include(out, item) {
				out = append(out, item)
			}
		}
		return out
	}
	known := map[string]bool{}
	skills := slices.Clone(array(current.Get("skills")))
	for _, skill := range skills {
		known[skillKey(skill)] = true
	}
	skills = append(skills, unseen(array(next.Get("skills")), known, skillKey)...)
	return js.Obj("deviceId", current.Get("deviceId"), "dirs", union("dirs"), "instructionPaths", union("instructionPaths"), "skills", skills)
}

// ToolDone is a settled call with its result as the model sees it.
type ToolDone struct{ Call, Result *js.Object }

// Unlock records what the results of a step give to later ones: the tools they
// activated and the agent files they found. The state is the run's, with
// `operationToolSet`, `activatedStepTools` and `discoveredAgentFiles`; the last
// two are returned anew.
func Unlock(state *js.Object, results []ToolDone, step int) (activated []any, discovered *js.Object) {
	activated = slices.Clone(array(state.Get("activatedStepTools")))
	discovered = js.AsObject(state.Get("discoveredAgentFiles"))
	manifests := EffectiveManifests(state)
	for _, done := range results {
		own := js.AsObject(done.Result.Get("state"))
		if record := js.AsObject(own.Get(discoveryKey)); isDiscovery(record, "instructionPaths") {
			discovered = mergeDiscovery(discovered, record)
		}
		var ids []any
		for _, tool := range array(own.Get("activatedTools")) {
			ids = append(ids, get(tool, "identifier"))
		}
		if opensSkills(done) && js.Truthy(get(state, "operationToolSet", "deferredManifestMap", skillsTool)) {
			ids = append(ids, skillsTool)
		}
		for _, id := range ids {
			if find(activated, "id", id) == nil {
				activated = append(activated, js.Obj("activatedAtStep", float64(step), "afterToolCallId", done.Call.Get("id"), "id", id, "manifest", manifests.Get(js.String(id)), "source", "discovery"))
			}
		}
	}
	return activated, discovered
}

// ActivatorFacts are what the activator reads of every tool of the run, which it
// finds by any name the model saw. Nil for a call of another tool.
func ActivatorFacts(state *js.Object, identifier string) *js.Object {
	if identifier != activatorTool {
		return nil
	}
	known := js.Obj()
	for id, manifest := range EffectiveManifests(state).All() {
		apis := []any{}
		for _, api := range array(get(manifest, "api")) {
			apis = append(apis, js.Obj("name", get(api, "name")))
		}
		known.Set(id, js.Obj(
			"api", apis, "identifier", get(manifest, "identifier"),
			"meta", js.Obj("title", coalesce(get(manifest, "meta", "title"), js.Undefined)),
			"type", coalesce(get(manifest, "type"), js.Undefined),
		))
	}
	return known
}

// opensSkills reports a call after which the run needs the skills tool.
func opensSkills(done ToolDone) bool {
	if !js.Truthy(done.Result.Get("success")) {
		return false
	}
	api := done.Call.Get("apiName")
	switch done.Call.Get("identifier") {
	case "builtin-skill-store", "lobe-skill-store":
		return api == "importFromMarket" || api == "importSkill"
	case activatorTool:
		return api == "activateTools" && len(array(get(done.Result, "state", "activatedSkills"))) > 0
	}
	return false
}
