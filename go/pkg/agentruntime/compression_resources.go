package agentruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// resourceLists has the lists of a CompressionResources with their limits, in
// the order they are stored.
var resourceLists = []struct {
	name  string
	limit int
}{{"modifiedFiles", 20}, {"readFiles", 20}, {"skills", 10}, {"urls", 15}}

// resource says which argument of a tool names something worth reading again.
// Item is the property of each element when the argument is a list.
type resource struct{ list, argument, item string }

var toolResources = map[string]resource{
	"builtin-browser.navigate":          {list: "urls", argument: "url"},
	"lobe-browser.navigate":             {list: "urls", argument: "url"},
	"lobe-cloud-sandbox.editFile":       {list: "modifiedFiles", argument: "path"},
	"lobe-cloud-sandbox.moveFiles":      {list: "modifiedFiles", argument: "operations", item: "destination"},
	"lobe-cloud-sandbox.readFile":       {list: "readFiles", argument: "path"},
	"lobe-cloud-sandbox.writeFile":      {list: "modifiedFiles", argument: "path"},
	"lobe-local-system.editFile":        {list: "modifiedFiles", argument: "file_path"},
	"lobe-local-system.moveFiles":       {list: "modifiedFiles", argument: "items", item: "newPath"},
	"lobe-local-system.readFile":        {list: "readFiles", argument: "path"},
	"lobe-local-system.writeFile":       {list: "modifiedFiles", argument: "path"},
	"lobe-web-browsing.crawlSinglePage": {list: "urls", argument: "url"},
}

type resources map[string][]string

// add puts a name at the end of its list. It must fit on one line of a prompt
// and not close the block around it.
func (r resources) add(list string, value any) {
	name := js.AsString(value)
	unsafe := func(c rune) bool { return c < 0x20 || c == 0x7F || c == '<' || c == '>' }
	if isBlank(name) || js.Units(name) > 512 || strings.ContainsFunc(name, unsafe) {
		return
	}
	name = js.Trim(name)
	if at := slices.Index(r[list], name); at >= 0 {
		r[list] = slices.Delete(r[list], at, at+1)
	}
	r[list] = append(r[list], name)
}

func (r resources) collect(message any) {
	status := get(message, "pluginIntervention", "status")
	if get(message, "role") != "tool" || js.Truthy(get(message, "pluginError")) || js.Truthy(status) && status != "approved" && status != "none" {
		return
	}
	call := js.AsObject(get(message, "plugin"))
	identifier, api := js.AsString(call.Get("identifier")), js.AsString(call.Get("apiName"))
	if isSkillTool(identifier) {
		state := get(message, "pluginState")
		switch api {
		case "activateSkill":
			r.add("skills", get(state, "name"))
		case "activateTools":
			for _, skill := range array(get(state, "activatedSkills")) {
				r.add("skills", get(skill, "name"))
			}
		}
		return
	}
	arguments, err := js.Parse(js.AsString(call.Get("arguments")))
	if err != nil {
		return
	}
	if identifier == "lobe-web-browsing" && api == "crawlMultiPages" {
		for _, url := range array(get(arguments, "urls")) {
			r.add("urls", url)
		}
	} else if found, ok := toolResources[identifier+"."+api]; ok && found.item == "" {
		r.add(found.list, get(arguments, found.argument))
	} else if ok {
		for _, item := range array(get(arguments, found.argument)) {
			r.add(found.list, get(item, found.item))
		}
	}
}

// CompressionResources lists the files, pages and skills that compressed
// messages used, for the metadata of their summary, or returns nil. Messages
// are the rows without documents the user may no longer read, previous the
// lists of the summaries that the new one replaces.
func CompressionResources(messages, previous []any) *js.Object {
	found := resources{}
	for _, lists := range previous {
		for _, kind := range resourceLists {
			for _, value := range array(get(lists, kind.name)) {
				found.add(kind.name, value)
			}
		}
	}
	for _, message := range messages {
		found.collect(message)
	}
	out := js.Obj()
	for _, kind := range resourceLists {
		names := found[kind.name]
		if kind.name == "readFiles" {
			modified := array(out.Get("modifiedFiles"))
			names = slices.DeleteFunc(names, func(name string) bool { return include(modified, name) })
		}
		if len(names) > 0 {
			out.Set(kind.name, list(names[max(0, len(names)-kind.limit):]))
		}
	}
	if out.Len() == 0 {
		return nil
	}
	return out
}
