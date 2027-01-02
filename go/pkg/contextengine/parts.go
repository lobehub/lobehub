package contextengine

import (
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Part is a text of a request and the provider that wrote it. Items name what
// the text is made of where the provider says, such as each skill it lists.
type Part struct {
	Source string
	Text   string
	Items  []Part
}

// additions are the texts the providers added while the pipeline ran, in its
// order. Later stages can still move or replace them.
type additions struct {
	system, firstUser []Part
	variables         *variables
}

// runtimeContext is the shape renderChange gives to what context replay moves
// out of the system message and the first user message.
var runtimeContext = regexp.MustCompile(`(?s)^<runtime_context source="([^":]+)(?::[^"]*)?">\n.*\n</runtime_context>$`)

// Parts are the texts of the providers that the request really holds: those in
// its system messages, and those in its other messages. A text that a later
// stage replaced is in neither.
func (o Output) Parts() (system, others []Part) {
	added := o.additions.filled()
	items := map[string][]Part{}
	for _, part := range added.system {
		items[part.Source] = append(items[part.Source], part.Items...)
	}
	moved := map[string]bool{}
	var systemTexts, otherTexts []string
	for _, item := range o.Messages {
		message := obj(item)
		content := joinedText(message.Get("content"))
		if role(message) == "system" {
			systemTexts = append(systemTexts, content)
			continue
		}
		found := runtimeContext.FindStringSubmatch(content)
		if role(message) != "user" || found == nil {
			otherTexts = append(otherTexts, content)
			continue
		}
		source := found[1]
		moved[source] = true
		others = append(others, Part{Source: source, Text: content, Items: locate(items[source], []string{content})})
	}
	stayed := func(parts []Part) []Part {
		return filterParts(parts, func(part Part) bool { return !moved[part.Source] })
	}
	return locate(stayed(added.system), systemTexts), append(locate(stayed(added.firstUser), otherTexts), others...)
}

// filled are the additions as they read once their placeholders are filled.
func (a additions) filled() additions {
	if a.variables == nil {
		return a
	}
	// The names looked up here are not the ones the request uses.
	variables := *a.variables
	variables.filled = nil
	var fill func(parts []Part) []Part
	fill = func(parts []Part) []Part {
		out := make([]Part, len(parts))
		for i, part := range parts {
			out[i] = Part{Source: part.Source, Text: js.Trim(variables.fill(part.Text)), Items: fill(part.Items)}
		}
		return out
	}
	return additions{system: fill(a.system), firstUser: fill(a.firstUser)}
}

// locate keeps the parts that the texts hold. No two parts share a place.
func locate(parts []Part, texts []string) []Part {
	return filterParts(parts, func(part Part) bool {
		for i, text := range texts {
			if before, after, ok := strings.Cut(text, part.Text); ok && part.Text != "" {
				texts[i] = before + "\x00" + after
				return true
			}
		}
		return false
	})
}

func filterParts(parts []Part, keep func(Part) bool) []Part {
	var out []Part
	for _, part := range parts {
		if keep(part) {
			out = append(out, part)
		}
	}
	return out
}
