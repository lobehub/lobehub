package contextengine

import (
	"regexp"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // The container may have no zone files.

	"github.com/lobehub/lobehub/go/agent/js"
)

// variables answers `{{name}}` in the system role, the tool prompts and the
// injected text.
type variables struct {
	model, provider string
	timezone        string
	now             time.Time
	// valid is false for an eval date that does not parse.
	valid  bool
	values object
}

var fixedVariables = map[string]string{
	"locale":           "en-US",
	"arch":             "unknown",
	"defaultShell":     "the platform default shell (PowerShell on Windows, /bin/sh on macOS/Linux)",
	"desktopPath":      "(not reported)",
	"documentsPath":    "(not reported)",
	"downloadsPath":    "(not reported)",
	"homePath":         "(not reported)",
	"hostname":         "unknown",
	"musicPath":        "(not reported)",
	"picturesPath":     "(not reported)",
	"platform":         "unknown",
	"userDataPath":     "(not reported)",
	"videosPath":       "(not reported)",
	"workingDirectory": "(not specified, use user Home directory as default)",
}

// Layouts of the en-US forms Intl prints. V8 puts a plain space before AM and
// PM where ICU has a narrow one.
var timeLayouts = map[string]string{
	"date":         "Monday, January 2, 2006",
	"datetime":     "1/2/2006, 3:04:05 PM",
	"day":          "02",
	"hour":         "15",
	"minute":       "04",
	"month":        "01",
	"second":       "05",
	"session_date": "Monday, January 2, 2006",
	"time":         "3:04:05 PM",
	"weekday":      "Monday",
	"year":         "2006",
}

// get returns the value of a name, undefined for an unknown one, and whether
// computing it throws, which stops the replacement of the whole text.
func (v *variables) get(name string) (value any, throws bool) {
	if v.values.Has(name) {
		return v.values.Get(name), false
	}
	if layout, ok := timeLayouts[name]; ok {
		if !v.valid {
			// The toLocale functions print this, the formatters throw.
			whole := name == "date" || name == "datetime" || name == "time" || name == "weekday"
			return "Invalid Date", !whole
		}
		zone, ok := location(v.timezone)
		if !ok {
			return nil, true
		}
		return v.now.In(zone).Format(layout), false
	}
	if fixed, ok := fixedVariables[name]; ok {
		return fixed, false
	}
	switch name {
	case "iso":
		return js.ISOString(float64(v.now.UnixMilli())), !v.valid
	case "timestamp":
		if !v.valid {
			return "NaN", false
		}
		return strconv.FormatInt(v.now.UnixMilli(), 10), false
	case "timezone":
		return v.timezone, false
	case "model":
		return v.model, false
	case "provider":
		return v.provider, false
	case "shellSyntaxGuidance":
		return texts.ShellSyntax, false
	case "sandbox_session_files":
		return texts.SandboxSessionFiles, false
	case "sandbox_workspace":
		return texts.SandboxWorkspace, false
	// The lookup also finds what every JavaScript object inherits.
	case "constructor":
		return js.Obj(), false
	case "toString":
		return "[object Undefined]", false
	case "isPrototypeOf":
		return false, false
	case "hasOwnProperty", "propertyIsEnumerable", "valueOf", "toLocaleString", "__proto__",
		"__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__":
		return nil, true
	}
	return js.Undefined, false
}

var zoneOffset = regexp.MustCompile(`^([+-])([01]\d|2[0-3])(?::?([0-5]\d))?$`)

// location finds a zone the way Intl does: an IANA name or a fixed offset.
func location(name string) (*time.Location, bool) {
	if m := zoneOffset.FindStringSubmatch(name); m != nil {
		hours, _ := strconv.Atoi(m[2])
		minutes, _ := strconv.Atoi(m[3])
		seconds := (hours*60 + minutes) * 60
		if m[1] == "-" {
			seconds = -seconds
		}
		return time.FixedZone(name, seconds), true
	}
	if name == "" || name == "Local" {
		return nil, false
	}
	zone, err := time.LoadLocation(name)
	return zone, err == nil
}

type token struct {
	start, end int
	key        string
}

func placeholderTokens(s string) []token {
	var tokens []token
	for at := 0; at < len(s); {
		start := strings.Index(s[at:], "{{")
		if start < 0 {
			break
		}
		start += at
		end := strings.Index(s[start+2:], "}}")
		if end < 0 {
			break
		}
		end += start + 2
		tokens = append(tokens, token{start, end + 2, js.Trim(s[start+2 : end])})
		at = end + 2
	}
	return tokens
}

// fill is parsePlaceholderVariables: a value may hold placeholders itself, one
// level deep.
func (v *variables) fill(s string) string {
	for range 2 {
		tokens := placeholderTokens(s)
		if len(tokens) == 0 {
			break
		}
		values := map[string]string{}
		for _, token := range tokens {
			value, throws := v.get(token.key)
			if throws {
				return s
			}
			if !js.IsUndefined(value) {
				values[token.key] = js.Join([]any{value}, "")
			}
		}
		if len(values) == 0 {
			break
		}
		var b strings.Builder
		at := 0
		for _, token := range tokens {
			b.WriteString(s[at:token.start])
			if value, ok := values[token.key]; ok {
				b.WriteString(value)
			} else {
				b.WriteString(s[token.start:token.end])
			}
			at = token.end
		}
		b.WriteString(s[at:])
		next := b.String()
		if next == s {
			break
		}
		s = next
	}
	return s
}

func toolIdentity(message object) (identifier, api string) {
	if folded := obj(message.Get("foldedToolResult")); folded != nil {
		return js.AsString(folded.Get("identifier")), js.AsString(folded.Get("apiName"))
	}
	if plugin := obj(message.Get("plugin")); js.Truthy(plugin.Get("identifier")) {
		return js.AsString(plugin.Get("identifier")), js.AsString(plugin.Get("apiName"))
	}
	if parts := strings.Split(js.AsString(message.Get("name")), toolNameSeparator); len(parts) > 1 {
		return parts[0], parts[1]
	}
	return "", ""
}

// hydrated reports whether a message's placeholders are filled in. Tool results
// are data, except the instructions an activation returns.
func hydrated(message object) bool {
	if role(message) != "tool" && !js.Truthy(message.Get("foldedToolResult")) {
		return true
	}
	switch identifier, api := toolIdentity(message); identifier {
	case "lobe-activator":
		return api == "activateTools" || api == "activateSkill"
	case "builtin-skills", "lobe-skills":
		return api == "activateSkill"
	}
	return false
}

func (v *variables) fillMessages(messages []any) (filled []any, count int) {
	filled = make([]any, len(messages))
	for i, item := range messages {
		filled[i] = item
		message := obj(item)
		if !hydrated(message) {
			continue
		}
		if content, changed := mapMessageText(message.Get("content"), v.fill); changed {
			filled[i] = message.With("content", content)
			count++
		}
	}
	return filled, count
}

// fillPlaceholders is PlaceholderVariablesProcessor.
func (e *engine) fillPlaceholders(s *state) *state {
	s = s.clone()
	var count int
	s.messages, count = e.variables.fillMessages(s.messages)
	if mark := js.AsString(s.metadata.Get("conversationLiteralMark")); mark != "" {
		s.messages = restoreLiterals(s.messages, mark)
	}
	s.metadata.Set("placeholderVariablesProcessed", float64(count))
	return s
}
