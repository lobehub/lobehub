package contextengine

import (
	"fmt"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// The instructions of an activated tool or skill belong in one place: either
// the system prompt or the result of the activation.

const (
	activator      = "lobe-activator"
	activationNote = "Usage instructions for the activated items are in the system prompt."
)

type activations struct {
	manifests            map[string]object
	skillsByID, skillsBy map[string]object
}

func (a *activations) skill(state object) object {
	if id := js.AsString(state.Get("identifier")); id != "" {
		if skill := a.skillsByID[id]; skill != nil {
			return skill
		}
	}
	if name := js.AsString(state.Get("name")); name != "" {
		return a.skillsBy[js.ToLower(name)]
	}
	return nil
}

// injectedManifests are the ones described in the system prompt.
func (e *engine) injectedManifests() []any {
	if !e.params.canUseFC {
		return nil
	}
	return promptManifests(e.params.manifests)
}

// trimActivations is ActivationResultTrimProcessor.
func (e *engine) trimActivations(s *state) *state {
	a := &activations{map[string]object{}, map[string]object{}, map[string]object{}}
	for _, manifest := range e.injectedManifests() {
		a.manifests[text(obj(manifest).Get("identifier"))] = obj(manifest)
	}
	if e.isAgentMode {
		for _, item := range activatedSkills(e.params.enabledSkills) {
			skill := obj(item)
			a.skillsByID[text(skill.Get("identifier"))] = skill
			a.skillsBy[js.ToLower(js.AsString(skill.Get("name")))] = skill
		}
	}
	if len(a.manifests) == 0 && len(a.skillsByID) == 0 || js.Truthy(obj(s.metadata.Get("agentDocumentSystemReplace")).Get("replaced")) {
		return s
	}
	s = s.clone()
	saved, trimmed := 0, 0
	for i, item := range s.messages {
		message := obj(item)
		content, ok := isString(message.Get("content"))
		plugin := obj(message.Get("plugin"))
		if role(message) != "tool" || !ok || content == "" || plugin == nil {
			continue
		}
		identifier, state, next := plugin.Get("identifier"), obj(message.Get("pluginState")), ""
		switch plugin.Get("apiName") {
		case "activateTools":
			if identifier == activator {
				next = a.toolsResult(state, content)
			}
		case "activateSkill":
			if identifier == activator || identifier == "builtin-skills" || identifier == "lobe-skills" {
				next = a.skillResult(state, content)
			}
		}
		if next == "" {
			continue
		}
		trimmed++
		saved += js.Units(content) - js.Units(next)
		s.messages[i] = message.With("content", next)
	}
	return marks("activationResultTrim", js.Obj("savedChars", float64(saved), "trimmedMessages", float64(trimmed)))(s)
}

func (a *activations) toolsResult(state object, content string) string {
	tools := list(state.Get("activatedTools"))
	var skills []any
	for _, skill := range list(state.Get("activatedSkills")) {
		if js.Truthy(skill) {
			skills = append(skills, skill)
		}
	}
	if len(tools) == 0 && len(skills) == 0 {
		return ""
	}
	var names []string
	for _, item := range tools {
		id := js.AsString(obj(item).Get("identifier"))
		manifest := a.manifests[id]
		if id == "" || manifest == nil {
			return ""
		}
		apis := list(manifest.Get("api"))
		for _, api := range apis {
			names = append(names, id+"."+text(obj(api).Get("name")))
		}
		if len(apis) == 0 {
			names = append(names, id)
		}
	}
	var remainders []string
	if len(skills) > 0 {
		var ok bool
		if remainders, ok = a.remainders(content, skills); !ok {
			return ""
		}
	}
	var parts []string
	if names != nil {
		parts = append(parts, "Successfully activated tools: "+strings.Join(names, ", ")+".")
	}
	if len(skills) > 0 {
		labels := make([]any, len(skills))
		for i, item := range skills {
			labels[i] = first(obj(item).Get("name"), obj(item).Get("identifier"))
		}
		parts = append(append(parts, "Activated skills: "+js.Join(labels, ", ")+"."), remainders...)
	}
	if active := list(state.Get("alreadyActive")); len(active) > 0 {
		parts = append(parts, "Already active: "+js.Join(active, ", ")+".")
	}
	explained := map[any]bool{}
	for _, item := range unavailableTools(state, content) {
		parts = append(parts, "Not available: "+item[0]+". "+item[1])
		explained[item[0]] = true
	}
	var missing []any
	for _, id := range list(state.Get("notFound")) {
		if !explained[text(id)] {
			missing = append(missing, id)
		}
	}
	if missing != nil {
		parts = append(parts, "Not found: "+js.Join(missing, ", ")+".")
	}
	return strings.Join(append(parts, activationNote), "\n")
}

func unavailableTools(state object, content string) [][2]string {
	var out [][2]string
	if items, ok := js.AsArray(state.Get("notAvailable")); ok {
		for _, item := range items {
			id, reason := obj(item).Get("identifier"), obj(item).Get("reason")
			if js.Truthy(id) && js.Truthy(reason) {
				out = append(out, [2]string{text(id), text(reason)})
			}
		}
		return out
	}
	// Results from before the field existed only have the text.
	for _, id := range list(state.Get("notFound")) {
		_, rest, ok := strings.Cut(content, "\nNot available: "+text(id)+". ")
		if !ok {
			continue
		}
		reason, _, _ := strings.Cut(rest, "\n")
		if reason = js.Trim(reason); reason != "" {
			out = append(out, [2]string{text(id), reason})
		}
	}
	return out
}

// remainders returns what follows each skill's instructions in the result.
func (a *activations) remainders(content string, skills []any) ([]string, bool) {
	type span struct{ start, end int }
	var spans []span
	from := 0
	for _, item := range skills {
		body := js.AsString(a.skill(obj(item)).Get("content"))
		at := strings.Index(content[from:], body)
		if body == "" || at < 0 {
			return nil, false
		}
		spans = append(spans, span{from + at, from + at + len(body)})
		from += at + len(body)
	}
	var out []string
	for i, own := range spans {
		to := len(content)
		if i+1 < len(spans) {
			to = spans[i+1].start
		}
		for _, label := range []string{"\nAlready active:", "\nNot available:", "\nNot found:"} {
			if at := strings.Index(content[own.end:], label); at >= 0 {
				to = min(to, own.end+at)
			}
		}
		if rest := js.Trim(content[own.end:to]); rest != "" {
			out = append(out, rest)
		}
	}
	return out, true
}

func (a *activations) skillResult(state object, content string) string {
	if !js.Truthy(state.Get("name")) && !js.Truthy(state.Get("identifier")) {
		return ""
	}
	skill := a.skill(state)
	body := js.AsString(skill.Get("content"))
	if body == "" {
		return ""
	}
	note := fmt.Sprintf(`Skill "%s" activated. Its full instructions are available in the system prompt.`, text(first(state.Get("name"), skill.Get("name"))))
	if rest, ok := strings.CutPrefix(content, body); ok && js.Trim(rest) != "" {
		note += "\n\n" + js.Trim(rest)
	}
	return note
}

func isActivation(message object) bool {
	plugin := obj(message.Get("plugin"))
	_, isText := isString(message.Get("content"))
	return role(message) == "tool" && js.Truthy(message.Get("tool_call_id")) && isText &&
		plugin.Get("identifier") == activator && plugin.Get("apiName") == "activateTools"
}

// activatedToolIDs names the tools as they are now: one activated under a former
// name still is.
func (e *engine) activatedToolIDs(state any) []string {
	var ids []string
	for _, tool := range list(obj(state).Get("activatedTools")) {
		if id := obj(tool).Get("identifier"); js.Truthy(id) {
			ids = append(ids, e.params.current(text(id)))
		}
	}
	return ids
}

// anchorActivations is ToolActivationAnchorProcessor: it plans how a request
// can present activated tools at the point of their activation, which leaves
// the start of the prompt unchanged.
func (e *engine) anchorActivations(s *state) *state {
	manifests := e.injectedManifests()
	if own := obj(s.metadata.Get("contextReplaySnapshot")); own != nil {
		results := e.replayedActivations(s.messages, own, manifests)
		if results == nil {
			return s
		}
		s = s.clone()
		for i, item := range s.messages {
			if message := obj(item); role(message) == "tool" && message.Get("tool_call_id") == obj(results[0]).Get("callId") {
				s.messages[i] = message.With("toolActivationPlan", js.Obj("results", results))
				break
			}
		}
		return s
	}
	system, isText := "", false
	if at := indexOfRole(s.messages, "system"); at >= 0 {
		system, isText = isString(obj(s.messages[at]).Get("content"))
	}
	if len(manifests) == 0 || !isText {
		return s
	}
	render := func(manifests []any) string { return e.variables.fill(toolInstructions(manifests)) }
	remaining := newManifestQueue(manifests)
	var results []any
	firstResult := -1
	for i, item := range s.messages {
		message := obj(item)
		if !isActivation(message) {
			continue
		}
		var activated []any
		for _, id := range e.activatedToolIDs(message.Get("pluginState")) {
			if manifest := remaining.byID[id]; len(list(manifest.Get("api"))) > 0 {
				remaining.remove(id)
				activated = append(activated, manifest)
			}
		}
		if activated == nil {
			continue
		}
		note := "Usage instructions for the activated tools follow."
		if len(list(obj(message.Get("pluginState")).Get("activatedSkills"))) > 0 {
			note = "Usage instructions for the activated tools follow; skill instructions are in the system prompt."
		}
		body := js.AsString(message.Get("content"))
		switch {
		case strings.Contains(body, activationNote):
			body = strings.Replace(body, activationNote, note, 1)
		case body == "":
			body = note
		default:
			body += "\n" + note
		}
		results = append(results, js.Obj("callId", message.Get("tool_call_id"), "content", body+"\n\n"+render(activated), "toolNames", e.toolNames(activated)))
		if firstResult < 0 {
			firstResult = i
		}
	}
	if results == nil {
		return s
	}
	plan := js.Obj("results", results)
	if !js.Truthy(obj(s.metadata.Get("agentDocumentSystemReplace")).Get("replaced")) {
		original := render(manifests)
		start := strings.Index(system, original)
		if start < 0 || strings.Contains(system[start+1:], original) {
			return s
		}
		replacement := render(remaining.left())
		if replacement == "" {
			if strings.HasSuffix(system[:start], "\n\n") {
				start -= 2
				original = "\n\n" + original
			} else if strings.HasPrefix(system[start+len(original):], "\n\n") {
				original += "\n\n"
			}
		}
		plan.Set("system", js.Obj("original", original, "replacement", replacement, "start", float64(js.Units(system[:start]))))
	}
	s = s.clone()
	s.messages[firstResult] = obj(s.messages[firstResult]).With("toolActivationPlan", plan)
	return s
}

func (e *engine) toolNames(manifests []any) []any {
	var names []any
	for _, tool := range e.manifestTools(manifests) {
		names = append(names, obj(obj(tool).Get("function")).Get("name"))
	}
	return names
}

// manifestQueue hands out each manifest once.
type manifestQueue struct {
	order []string
	byID  map[string]object
}

func newManifestQueue(manifests []any) *manifestQueue {
	q := &manifestQueue{byID: map[string]object{}}
	for _, item := range manifests {
		id := text(obj(item).Get("identifier"))
		if q.byID[id] == nil {
			q.order = append(q.order, id)
		}
		q.byID[id] = obj(item)
	}
	return q
}

func (q *manifestQueue) remove(id string) { delete(q.byID, id) }

func (q *manifestQueue) left() []any {
	var out []any
	for _, id := range q.order {
		if manifest := q.byID[id]; manifest != nil {
			out = append(out, manifest)
		}
	}
	return out
}

// replayedActivations is replayToolActivationPlan: only a tool that was not
// there when the conversation started and has not changed since can stay at its
// activation.
func (e *engine) replayedActivations(messages []any, own object, manifests []any) []any {
	definitions := obj(own.Get("toolDefinitions"))
	if definitions == nil {
		return nil
	}
	history := filter(snapshotsOf(messages), func(snapshot object) bool { return sameValue(snapshot.Get("sessionKey"), own.Get("sessionKey")) })
	if len(history) == 0 {
		return nil
	}
	baseline := obj(obj(history[0]).Get("toolDefinitions"))
	if baseline == nil {
		return nil
	}
	seen := js.Obj()
	for _, snapshot := range append(history, any(own)) {
		for name, revision := range obj(obj(snapshot).Get("toolDefinitions")).All() {
			if !seen.Has(name) {
				seen.Set(name, revision)
			}
		}
	}
	remaining := newManifestQueue(manifests)
	var results []any
	for _, item := range messages {
		message := obj(item)
		if !isActivation(message) {
			continue
		}
		var names []any
		revisions := js.Obj()
		for _, id := range e.activatedToolIDs(message.Get("pluginState")) {
			manifest := remaining.byID[id]
			if manifest == nil {
				continue
			}
			remaining.remove(id)
			for _, name := range e.toolNames([]any{manifest}) {
				if key := js.AsString(name); !baseline.Has(key) && sameValue(seen.Get(key), definitions.Get(key)) {
					names = append(names, name)
					revisions.Set(key, definitions.Get(key))
				}
			}
		}
		if names != nil {
			results = append(results, js.Obj("callId", message.Get("tool_call_id"), "content", message.Get("content"), "toolNames", names, "definitionRevisions", revisions))
		}
	}
	return results
}
