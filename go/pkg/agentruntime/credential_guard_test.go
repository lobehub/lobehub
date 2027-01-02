package agentruntime

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestCredentialInjectionGuard(t *testing.T) {
	injectCall := js.Obj(
		"apiName", "injectCredsToSandbox",
		"arguments", `{"keys":["DC_CLI_TOKEN"]}`,
		"id", "call-1",
		"identifier", "lobe-creds",
	)
	permError := js.Obj(
		"content", "Credential environment permission error: Failed to prepare credential environment permissions.",
		"error", js.Obj(
			"message", "Failed to prepare credential environment permissions",
			"type", "CredentialEnvironmentPermissionError",
		),
		"state", js.Obj(
			"errorType", "CredentialEnvironmentPermissionError",
			"failedKeys", []any{"DC_CLI_TOKEN"},
			"injected", []any{},
			"notFound", []any{},
			"success", false,
		),
		"success", false,
	)

	failed := UpdateFailedCredentialInjections(nil, injectCall, permError)
	if failed == nil || failed.Get("DC_CLI_TOKEN") == nil {
		t.Fatalf("expected DC_CLI_TOKEN to be recorded as failed, got %v", failed)
	}

	// Command and local credential file reads must be blocked.
	for _, blockedCall := range []*js.Object{
		js.Obj("apiName", "runCommand", "arguments", `{"command":"dc ops query"}`, "identifier", "lobe-cloud-sandbox"),
		js.Obj("apiName", "executeCode", "arguments", `{"code":"print(1)"}`, "identifier", "lobe-cloud-sandbox"),
		js.Obj("apiName", "execScript", "arguments", `{"command":"dc status"}`, "identifier", "builtin-skills"),
		js.Obj("apiName", "runCommand", "arguments", `{"command":"dc status"}`, "identifier", "lobe-local-system"),
		js.Obj("apiName", "readFile", "arguments", `{"path":"~/.dc/token"}`, "identifier", "lobe-local-system"),
		js.Obj("apiName", "readFile", "arguments", `{"path":"~/.creds/.env"}`, "identifier", "lobe-cloud-sandbox"),
	} {
		block := CredentialInjectionBlock(failed, blockedCall)
		if block == nil {
			t.Fatalf("expected %s/%s to be blocked", blockedCall.Get("identifier"), blockedCall.Get("apiName"))
		}
		if !IsBlocked(block) {
			t.Fatalf("expected blocked result to satisfy IsBlocked")
		}
		if !strings.Contains(js.String(block.Get("content")), "DC_CLI_TOKEN") {
			t.Fatalf("expected blocked content to name DC_CLI_TOKEN, got %q", block.Get("content"))
		}
	}

	// Recovery calls remain allowed (both current and upcoming identifiers).
	if CredentialInjectionBlock(failed, injectCall) != nil {
		t.Fatalf("expected retry injectCredsToSandbox to remain allowed")
	}
	upcomingCall := js.Obj("apiName", "injectCredsToSandbox", "arguments", `{"keys":["DC_CLI_TOKEN"]}`, "id", "call-upcoming", "identifier", "builtin-vaults")
	if !IsCredentialInjectionCall(upcomingCall) {
		t.Fatalf("expected upcoming builtin-vaults/injectCredsToSandbox to be recognized as credential injection")
	}
	if CredentialInjectionBlock(failed, upcomingCall) != nil {
		t.Fatalf("expected upcoming builtin-vaults recovery call to remain allowed")
	}

	// Retry succeeding for DC_CLI_TOKEN + SHEAF_TOKEN clears the block.
	retryCall := js.Obj(
		"apiName", "injectCredsToSandbox",
		"arguments", `{"keys":["DC_CLI_TOKEN","SHEAF_TOKEN"]}`,
		"id", "call-2",
		"identifier", "lobe-creds",
	)
	retrySuccess := js.Obj(
		"content", "Credentials injected successfully: DC_CLI_TOKEN, SHEAF_TOKEN.",
		"state", js.Obj("injected", []any{"DC_CLI_TOKEN", "SHEAF_TOKEN"}, "success", true),
		"success", true,
	)
	cleared := UpdateFailedCredentialInjections(failed, retryCall, retrySuccess)
	if cleared != nil {
		t.Fatalf("expected failed ledger to clear on retry success, got %v", cleared)
	}

	// SandboxUnreachable should not block device commands.
	unreachable := js.Obj(
		"content", "Cannot inject credentials into the cloud sandbox",
		"error", js.Obj("message", "The cloud sandbox is not reachable in this run", "type", "SandboxUnreachable"),
		"success", false,
	)
	if got := UpdateFailedCredentialInjections(nil, injectCall, unreachable); got != nil {
		t.Fatalf("expected SandboxUnreachable not to record a block, got %v", got)
	}
}
