package engine

import (
	"context"
	"fmt"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

type builtinCall struct {
	identifier string
	apiName    string
	arguments  string
}

func saysBuiltin(calls ...builtinCall) reply {
	return func(context.Context, *Request) (*modelruntime.Completion, error) {
		c := &modelruntime.Completion{
			FinishReason: "tool_calls",
			Usage:        js.Obj("cost", 0.25, "totalInputTokens", 10.0, "totalOutputTokens", 5.0, "totalTokens", 15.0),
		}
		for i, call := range calls {
			c.ToolCalls = append(c.ToolCalls, js.Obj(
				"function", js.Obj(
					"arguments", call.arguments,
					"name", call.identifier+"____"+call.apiName+"____builtin",
				),
				"id", fmt.Sprintf("call_%s_%d", call.apiName, i),
				"type", "function",
			))
		}
		return c, nil
	}
}

// When workspace credential injection fails, the Go engine must run injection
// before sibling commands in the same batch, block fallback commands before
// dispatch, and unblock once a retry succeeds.
func TestCredentialInjectionGuardBlocksFallbackAndUnblocksOnRetry(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{
		// Same batch: command emitted before injection; injection must run first and block command.
		saysBuiltin(
			builtinCall{identifier: "lobe-cloud-sandbox", apiName: "runCommand", arguments: `{"command":"dc ops query"}`},
			builtinCall{identifier: "lobe-creds", apiName: "injectCredsToSandbox", arguments: `{"keys":["DC_CLI_TOKEN"]}`},
		),
		// Next turn: retry injection succeeds, then follow-up command runs.
		saysBuiltin(
			builtinCall{identifier: "lobe-creds", apiName: "injectCredsToSandbox", arguments: `{"keys":["DC_CLI_TOKEN","SHEAF_TOKEN"]}`},
		),
		saysBuiltin(
			builtinCall{identifier: "lobe-cloud-sandbox", apiName: "runCommand", arguments: `{"command":"dc ops query"}`},
		),
		says("done"),
	}

	req := w.request()
	credsManifest := `{"identifier":"lobe-creds","meta":{"title":"Creds"},"type":"builtin","api":[{"name":"injectCredsToSandbox","description":"Inject creds","parameters":{"type":"object","properties":{"keys":{"type":"array"}}}}]}`
	sandboxManifest := `{"identifier":"lobe-cloud-sandbox","meta":{"title":"Sandbox"},"type":"builtin","api":[{"name":"runCommand","description":"Run command","parameters":{"type":"object","properties":{"command":{"type":"string"}}}}]}`
	req.Toolset.Tools = append(req.Toolset.Tools,
		&agentruntimev1.Tool{Identifier: "lobe-creds", ManifestJson: credsManifest, Source: "builtin", Executor: "server"},
		&agentruntimev1.Tool{Identifier: "lobe-cloud-sandbox", ManifestJson: sandboxManifest, Source: "builtin", Executor: "server"},
	)
	req.Toolset.EnabledIds = append(req.Toolset.EnabledIds, "lobe-creds", "lobe-cloud-sandbox")
	defs := list(must(js.Parse(req.Toolset.DefinitionsJson)))
	defs = append(defs,
		js.Obj("function", js.Obj("description", "Inject creds", "name", "lobe-creds____injectCredsToSandbox____builtin", "parameters", js.Obj("type", "object", "properties", js.Obj())), "type", "function"),
		js.Obj("function", js.Obj("description", "Run command", "name", "lobe-cloud-sandbox____runCommand____builtin", "parameters", js.Obj("type", "object", "properties", js.Obj())), "type", "function"),
	)
	req.Toolset.DefinitionsJson = string(js.Stringify(defs))

	injectAttempts := 0
	runCommandAttempts := 0
	w.tools["injectCredsToSandbox"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		injectAttempts++
		if injectAttempts == 1 {
			return receive(&agentruntimev1.ExecuteToolEvent{
				Kind: &agentruntimev1.ExecuteToolEvent_Result{
					Result: &agentruntimev1.ToolResult{
						Content:   "Credential environment permission error: Failed to prepare credential environment permissions.",
						ErrorJson: `{"message":"Failed to prepare credential environment permissions","type":"CredentialEnvironmentPermissionError"}`,
						StateJson: `{"errorType":"CredentialEnvironmentPermissionError","failedKeys":["DC_CLI_TOKEN"],"injected":[],"notFound":[],"success":false}`,
						Success:   false,
					},
				},
			})
		}
		return receive(&agentruntimev1.ExecuteToolEvent{
			Kind: &agentruntimev1.ExecuteToolEvent_Result{
				Result: &agentruntimev1.ToolResult{
					Content:   "Credentials injected successfully: DC_CLI_TOKEN, SHEAF_TOKEN.",
					StateJson: `{"failedKeys":[],"injected":["DC_CLI_TOKEN","SHEAF_TOKEN"],"notFound":[],"success":true}`,
					Success:   true,
				},
			},
		})
	}
	w.tools["runCommand"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		runCommandAttempts++
		return receive(succeeds("dc-ok"))
	}

	w.engine()
	w.start(req)
	w.finished("done", "done")

	w.equal(injectAttempts, 2)
	w.equal(runCommandAttempts, 1)
	contents := w.read(`SELECT string_agg(content, E'\n') FROM messages WHERE role = 'tool'`)
	if !strings.Contains(contents, "Blocked before execution") {
		t.Fatalf("expected first runCommand to be blocked before execution, got: %s", contents)
	}
	if !strings.Contains(contents, "dc-ok") {
		t.Fatalf("expected second runCommand to run after retry succeeded, got: %s", contents)
	}
}

func TestCredentialInjectionGuardDoesNotBlockOnNotFoundKeys(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{
		saysBuiltin(
			builtinCall{identifier: "lobe-creds", apiName: "injectCredsToSandbox", arguments: `{"keys":["GITHUB_TOKEN","SHEAF_TOKEN"]}`},
		),
		saysBuiltin(
			builtinCall{identifier: "lobe-creds", apiName: "injectCredsToSandbox", arguments: `{"keys":["github"]}`},
		),
		saysBuiltin(
			builtinCall{identifier: "lobe-cloud-sandbox", apiName: "runCommand", arguments: `{"command":"gh auth status"}`},
		),
		says("done"),
	}

	req := w.request()
	credsManifest := `{"identifier":"lobe-creds","meta":{"title":"Creds"},"type":"builtin","api":[{"name":"injectCredsToSandbox","description":"Inject creds","parameters":{"type":"object","properties":{"keys":{"type":"array"}}}}]}`
	sandboxManifest := `{"identifier":"lobe-cloud-sandbox","meta":{"title":"Sandbox"},"type":"builtin","api":[{"name":"runCommand","description":"Run command","parameters":{"type":"object","properties":{"command":{"type":"string"}}}}]}`
	req.Toolset.Tools = append(req.Toolset.Tools,
		&agentruntimev1.Tool{Identifier: "lobe-creds", ManifestJson: credsManifest, Source: "builtin", Executor: "server"},
		&agentruntimev1.Tool{Identifier: "lobe-cloud-sandbox", ManifestJson: sandboxManifest, Source: "builtin", Executor: "server"},
	)
	req.Toolset.EnabledIds = append(req.Toolset.EnabledIds, "lobe-creds", "lobe-cloud-sandbox")
	defs := list(must(js.Parse(req.Toolset.DefinitionsJson)))
	defs = append(defs,
		js.Obj("function", js.Obj("description", "Inject creds", "name", "lobe-creds____injectCredsToSandbox____builtin", "parameters", js.Obj("type", "object", "properties", js.Obj())), "type", "function"),
		js.Obj("function", js.Obj("description", "Run command", "name", "lobe-cloud-sandbox____runCommand____builtin", "parameters", js.Obj("type", "object", "properties", js.Obj())), "type", "function"),
	)
	req.Toolset.DefinitionsJson = string(js.Stringify(defs))

	injectAttempts := 0
	runCommandAttempts := 0
	w.tools["injectCredsToSandbox"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		injectAttempts++
		if injectAttempts == 1 {
			return receive(&agentruntimev1.ExecuteToolEvent{
				Kind: &agentruntimev1.ExecuteToolEvent_Result{
					Result: &agentruntimev1.ToolResult{
						Content:   "Credentials injected successfully: SHEAF_TOKEN.\nNot found: GITHUB_TOKEN. Please configure them in Settings > Credentials.",
						StateJson: `{"failedKeys":[],"injected":["SHEAF_TOKEN"],"notFound":["GITHUB_TOKEN"],"success":false}`,
						Success:   true,
					},
				},
			})
		}
		return receive(&agentruntimev1.ExecuteToolEvent{
			Kind: &agentruntimev1.ExecuteToolEvent_Result{
				Result: &agentruntimev1.ToolResult{
					Content:   "Credentials injected successfully: github.",
					StateJson: `{"failedKeys":[],"injected":["github"],"notFound":[],"success":true}`,
					Success:   true,
				},
			},
		})
	}
	w.tools["runCommand"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		runCommandAttempts++
		return receive(succeeds("gh-ok"))
	}

	w.engine()
	w.start(req)
	w.finished("done", "done")

	w.equal(injectAttempts, 2)
	w.equal(runCommandAttempts, 1)
	contents := w.read(`SELECT string_agg(content, E'\n') FROM messages WHERE role = 'tool'`)
	if strings.Contains(contents, "Blocked before execution") {
		t.Fatalf("expected runCommand not to be blocked after notFound key, got: %s", contents)
	}
	if !strings.Contains(contents, "gh-ok") {
		t.Fatalf("expected runCommand to execute and return gh-ok, got: %s", contents)
	}
}
