package contextengine

import (
	"crypto/md5"
	"encoding/hex"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

const (
	toolNameSeparator  = "____"
	toolNameHashPrefix = "MD5HASH_"
)

func hashName(name string) string {
	sum := md5.Sum([]byte(strings.ToValidUTF8(name, "\uFFFD")))
	return toolNameHashPrefix + hex.EncodeToString(sum[:])[:12]
}

func normalizeName(name string) string {
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-' {
			continue
		}
		return hashName(name)
	}
	return name
}

// toolName is ToolNameResolver.generate. A name that is too long gets hashes
// for its parts.
func (e *engine) toolName(identifier, api, kind string) string {
	suffix := ""
	if kind != "" && kind != "builtin" && kind != "default" {
		suffix = toolNameSeparator + normalizeName(kind)
	}
	first, second := normalizeName(identifier), normalizeName(api)
	name := first + toolNameSeparator + second + suffix
	if limit := e.env.ToolNameMaxLength; limit > 0 && js.Units(name) >= limit {
		second = hashName(api)
		name = first + toolNameSeparator + second + suffix
		if js.Units(name) >= limit {
			name = hashName(identifier) + toolNameSeparator + second + suffix
		}
	}
	return name
}

func (e *engine) apiName(manifest, api object) string {
	return e.toolName(text(manifest.Get("identifier")), text(api.Get("name")), js.AsString(manifest.Get("type")))
}

// manifestTools is generateToolsFromManifest for a list of manifests.
func (e *engine) manifestTools(manifests []any) []any {
	var tools []any
	for _, item := range manifests {
		manifest := obj(item)
		for _, item := range list(manifest.Get("api")) {
			api := obj(item)
			parameters := api.Get("parameters")
			if schema := obj(parameters); schema.Get("type") == "object" {
				if _, ok := js.AsArray(schema.Get("required")); !ok {
					parameters = schema.With("required", []any{})
				}
			}
			tools = append(tools, js.Obj("function", js.Obj(
				"description", api.Get("description"), "name", e.apiName(manifest, api), "parameters", parameters,
			), "type", "function"))
		}
	}
	return tools
}

// promptManifests are the ones with something to say in the tool prompt.
func promptManifests(manifests []any) []any {
	return filter(manifests, func(m object) bool {
		return len(list(m.Get("api"))) > 0 || js.Truthy(m.Get("systemRole"))
	})
}

func toolInstructions(manifests []any) string {
	shown := promptManifests(manifests)
	if len(shown) == 0 {
		return ""
	}
	tags := mapText(shown, "\n", func(m object) string {
		meta := obj(m.Get("meta"))
		name := text(or(meta.Get("title"), m.Get("identifier")))
		if systemRole := m.Get("systemRole"); js.Truthy(systemRole) {
			return "<tool name=\"" + name + "\">\n<tool.instructions>" + text(systemRole) + "</tool.instructions>\n</tool>"
		}
		return "<tool name=\"" + name + "\">" + text(or(meta.Get("description"), "no description")) + "</tool>"
	})
	return "<tools description=\"The tools you can use below\">\n" + tags + "\n</tools>"
}

func hasManifest(manifests []any, identifier string) bool {
	return find(manifests, func(m object) bool { return m.Get("identifier") == identifier }) != nil
}
