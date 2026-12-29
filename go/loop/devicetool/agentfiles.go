package devicetool

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

const (
	// scanKey asks a device, and holds its answer, for the instruction files
	// and skills of a directory that is new to the run.
	scanKey = "agentFileScan"
	// foundKey is where the engine looks for what is new.
	foundKey = "agentFileDiscovery"
)

// agentFiles are the files of a project the run knows already.
type agentFiles struct {
	instructions, directories, skills, disabled []string
}

func texts(value any) []string {
	var out []string
	items, _ := js.AsArray(value)
	for _, item := range items {
		if text, ok := item.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

func values(items []string) []any {
	out := make([]any, len(items))
	for i, item := range items {
		out[i] = item
	}
	return out
}

// knownFiles joins what the run started with and what it found since.
func (f *facts) knownFiles() agentFiles {
	start := texts(f.device.Get("instructionPaths"))
	known := agentFiles{
		instructions: start, skills: texts(f.device.Get("skillNames")), disabled: texts(f.device.Get("disabledSkillIds")),
	}
	add := func(directory string) {
		if !slices.Contains(known.directories, directory) {
			known.directories = append(known.directories, directory)
		}
	}
	if f.directory != "" {
		add(f.directory)
	}
	for _, path := range start {
		add(paths{drivePath.Test(path)}.dir(path))
	}
	found := js.AsObject(f.step.Get("discoveredAgentFiles"))
	if found.Get("deviceId") != f.id {
		return known
	}
	known.instructions = append(slices.Clone(start), texts(found.Get("instructionPaths"))...)
	for _, directory := range texts(found.Get("dirs")) {
		add(directory)
	}
	skills, _ := js.AsArray(found.Get("skills"))
	for _, skill := range skills {
		known.skills = append(known.skills, js.AsString(js.AsObject(skill).Get("name")))
	}
	return known
}

// isNew reports whether a call works in a directory that was not looked at.
// A subdirectory of a known one can hold files of its own.
func (k agentFiles) isNew(api string, args *js.Object, directory string) bool {
	var touched []target
	switch api {
	case "runCommand":
		if command, ok := args.Get("command").(string); ok && args.Get("run_in_background") != true {
			touched = targetsOf(command)
		}
	case "editFile", "readFile", "writeFile":
		name := "path"
		if api == "editFile" {
			name = "file_path"
		}
		if path := js.AsString(args.Get(name)); js.Trim(path) != "" {
			touched = []target{{path: path}}
		}
	}
	return directory != "" && slices.ContainsFunc(touched, func(t target) bool {
		if strings.HasPrefix(t.path, "~") {
			return true
		}
		return !k.knows(target{pathsFor(directory).resolve(directory, t.path), t.directory})
	})
}

func (k agentFiles) knows(t target) bool {
	p := pathsFor(t.path)
	directory := p.dir(t.path)
	if t.directory {
		directory = p.trim(p.normalize(t.path))
	}
	return slices.ContainsFunc(k.directories, func(known string) bool { return p.trim(p.normalize(known)) == directory })
}

// collect turns the device's answer into what is new to the run.
func (k agentFiles) collect(result *js.Object, device string, asked bool) *js.Object {
	state := js.AsObject(result.Get("state"))
	if !state.Has(scanKey) {
		return result
	}
	scan := js.AsObject(state.Get(scanKey))
	state = state.Without(scanKey)
	directories := texts(scan.Get("dirs"))
	if !asked || len(directories) == 0 {
		return result.With("state", state)
	}
	instructions, skills := []any{}, []any{}
	items, _ := js.AsArray(scan.Get("instructions"))
	for _, item := range items {
		file := js.AsObject(item)
		path, ok := file.Get("path").(string)
		content, readable := file.Get("content").(string)
		if !ok || !readable || slices.Contains(k.instructions, path) {
			continue
		}
		source, ok := file.Get("source").(string)
		if !ok {
			source = "AGENTS.md"
		}
		instructions = append(instructions, js.Obj("content", content, "path", path, "source", source))
	}
	known := map[string]bool{}
	for _, name := range k.skills {
		known[js.ToLower(name)] = true
	}
	items, _ = js.AsArray(scan.Get("skills"))
	for _, item := range items {
		skill := js.AsObject(item)
		name, named := skill.Get("name").(string)
		path, located := skill.Get("path").(string)
		description := js.Trim(js.AsString(skill.Get("description")))
		if !named || !located || description == "" || skill.Get("scope") == "device" || skill.Get("disableModelInvocation") == true ||
			slices.Contains(k.disabled, "project:"+name) || known[js.ToLower(name)] {
			continue
		}
		known[js.ToLower(name)] = true
		skills = append(skills, js.Obj("description", description, "location", path, "name", name))
	}
	return result.With("state", state.Set(foundKey, js.Obj(
		"deviceId", device, "dirs", values(directories), "instructions", instructions, "skills", skills,
	)))
}
