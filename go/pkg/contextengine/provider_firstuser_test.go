package contextengine

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestAgentManagementAvailablePluginsInstruction(t *testing.T) {
	const wantInstruction = "The `available_plugins` list is ONLY for configuring agents via createAgent, updateAgent, or installPlugin — do NOT pass these plugin IDs to `activateTools`. Only tools listed in `<available_tools>` can be activated in the current conversation."

	withPlugins := agentManagement(js.Obj(
		"availablePlugins", []any{
			js.Obj(
				"identifier", "lobe-web-browsing",
				"name", "Web Browsing",
				"description", "Search the web",
				"type", "builtin",
			),
		},
	))
	if !strings.Contains(withPlugins, wantInstruction) {
		t.Fatalf("expected available_plugins instruction in output, got:\n%s", withPlugins)
	}
	if !strings.Contains(withPlugins, "<available_plugins>") {
		t.Fatalf("expected <available_plugins> block in output, got:\n%s", withPlugins)
	}

	withoutPlugins := agentManagement(js.Obj(
		"availableProviders", []any{
			js.Obj(
				"id", "openai",
				"name", "OpenAI",
				"models", []any{
					js.Obj(
						"id", "gpt-4o",
						"name", "GPT-4o",
					),
				},
			),
		},
	))
	if strings.Contains(withoutPlugins, wantInstruction) {
		t.Fatalf("did not expect available_plugins instruction without plugins, got:\n%s", withoutPlugins)
	}
}
