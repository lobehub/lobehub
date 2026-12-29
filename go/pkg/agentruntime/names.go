package agentruntime

import (
	"crypto/md5"
	"encoding/hex"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	nameSeparator = "____"
	hashPrefix    = "MD5HASH_"
)

// ToolNames maps tools to the function names a model sees and back. MaxLength
// is the length from which a name is shortened to a hash; zero never does.
type ToolNames struct{ MaxLength int }

var leadingInteger = regexp.MustCompile(`^[+-]?\d+`)

// ParseToolNames reads the setting TOOL_NAME_MAX_LENGTH: 64 unless it starts
// with a number that is not negative.
func ParseToolNames(setting string) ToolNames {
	n, err := strconv.Atoi(leadingInteger.FindString(strings.TrimLeftFunc(setting, js.IsSpace)))
	if err != nil || n < 0 {
		return ToolNames{64}
	}
	return ToolNames{n}
}

func hashName(name string) string {
	sum := md5.Sum([]byte(name))
	return hex.EncodeToString(sum[:])[:12]
}

func safeName(name string) string {
	for i := range len(name) {
		if c := name[i]; !isWordUnit(uint16(c)) && c != '-' {
			return hashPrefix + hashName(name)
		}
	}
	return name
}

// Generate is the function name of an API. The kind is the plugin's type.
func (t ToolNames) Generate(identifier, api, kind string) string {
	suffix := ""
	if kind != "" && kind != "builtin" && kind != "default" {
		suffix = nameSeparator + safeName(kind)
	}
	name := safeName(identifier) + nameSeparator + safeName(api) + suffix
	if t.MaxLength > 0 && len(name) >= t.MaxLength {
		name = safeName(identifier) + nameSeparator + hashPrefix + hashName(api) + suffix
		if len(name) >= t.MaxLength {
			name = hashPrefix + hashName(identifier) + nameSeparator + hashPrefix + hashName(api) + suffix
		}
	}
	return name
}

func (t ToolNames) generate(identifier string, api, manifest any) string {
	kind := ""
	if value := get(manifest, "type"); js.Truthy(value) {
		kind = js.String(value)
	}
	return t.Generate(identifier, js.String(api), kind)
}

// Resolve turns the calls of a reply into calls of real tools. It drops those
// whose name means nothing. Offered holds the names the model was given; nil
// is any tool of the manifests.
func (t ToolNames) Resolve(calls []any, manifests *js.Object, offered []string) []any {
	resolved := []any{}
	for _, item := range calls {
		call := js.AsObject(item)
		tool := t.resolve(call, manifests, offered)
		if tool == nil {
			if name := t.repair(nameOf(call), manifests, offered); name != "" {
				function := js.AsObject(call.Get("function")).With("name", name)
				tool = t.resolve(call.With("function", function), manifests, offered)
			}
		}
		if tool != nil {
			resolved = append(resolved, tool)
		}
	}
	return resolved
}

func nameOf(call any) string { return js.AsString(get(call, "function", "name")) }

func (t ToolNames) resolve(call, manifests *js.Object, offered []string) *js.Object {
	parts := strings.Split(nameOf(call), nameSeparator)
	identifier, api := parts[0], ""
	if len(parts) > 1 {
		api = parts[1]
	}
	if api == "" {
		// A name without its tool still counts when only one tool has it.
		var owners []string
		for id, manifest := range manifests.All() {
			if find(array(get(manifest, "api")), "name", identifier) != nil &&
				(offered == nil || slices.Contains(offered, t.generate(id, identifier, manifest))) {
				owners = append(owners, id)
			}
		}
		if len(owners) != 1 {
			return nil
		}
		identifier, api = owners[0], identifier
	}
	if hash, ok := strings.CutPrefix(identifier, hashPrefix); ok {
		for id := range manifests.All() {
			if hashName(id) == hash {
				identifier = id
				break
			}
		}
	}
	manifest := js.AsObject(manifests.Get(identifier))
	apis := array(manifest.Get("api"))
	if hash, ok := strings.CutPrefix(api, hashPrefix); ok {
		for _, item := range apis {
			if name := js.String(get(item, "name")); hashName(name) == hash {
				api = name
				break
			}
		}
	}
	if offered != nil && !slices.Contains(offered, nameOf(call)) && find(apis, "name", api) == nil {
		return nil
	}
	kind := coalesce(manifest.Get("type"), "builtin")
	if len(parts) > 2 {
		kind = parts[2]
	}
	return js.Obj(
		"apiName", api,
		"arguments", get(call, "function", "arguments"),
		"id", call.Get("id"),
		"identifier", identifier,
		"thoughtSignature", call.Get("thoughtSignature"),
		"type", kind,
	)
}

// squash reduces a name to its letters and digits.
func squash(name string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, js.ToLower(name))
}

// repair finds the one tool a name with a garbled separator can mean.
func (t ToolNames) repair(name string, manifests *js.Object, offered []string) string {
	wanted := squash(name)
	if wanted == "" {
		return ""
	}
	if offered == nil {
		for id, manifest := range manifests.All() {
			for _, api := range array(get(manifest, "api")) {
				offered = append(offered, t.generate(id, get(api, "name"), manifest))
			}
		}
	}
	found := ""
	for _, candidate := range offered {
		if squash(candidate) != wanted || candidate == found {
			continue
		}
		if found != "" {
			return ""
		}
		found = candidate
	}
	return found
}
