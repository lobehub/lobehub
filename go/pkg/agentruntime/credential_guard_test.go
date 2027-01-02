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

	// Recovery calls remain allowed.
	if CredentialInjectionBlock(failed, injectCall) != nil {
		t.Fatalf("expected retry injectCredsToSandbox to remain allowed")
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

	// notFound-only and notFound + partial success must never lock the run.
	notFoundOnlyCall := js.Obj(
		"apiName", "injectCredsToSandbox",
		"arguments", `{"keys":["GITHUB_TOKEN"]}`,
		"id", "call-3",
		"identifier", "lobe-creds",
	)
	notFoundLegacyFailure := js.Obj(
		"content", "Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.",
		"error", js.Obj("message", "Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.", "type", "InjectCredentialsFailed"),
		"state", js.Obj(
			"errorType", "InjectCredentialsFailed",
			"failedKeys", []any{"GITHUB_TOKEN"},
			"injected", []any{},
			"notFound", []any{"GITHUB_TOKEN"},
			"success", false,
		),
		"success", false,
	)
	if got := UpdateFailedCredentialInjections(nil, notFoundOnlyCall, notFoundLegacyFailure); got != nil {
		t.Fatalf("expected notFound-only not to record a block, got %v", got)
	}

	partialNotFoundCall := js.Obj(
		"apiName", "injectCredsToSandbox",
		"arguments", `{"keys":["GITHUB_TOKEN","SHEAF_TOKEN"]}`,
		"id", "call-4",
		"identifier", "lobe-creds",
	)
	partialNotFoundOutcome := js.Obj(
		"content", "Credentials injected successfully: SHEAF_TOKEN.\nNot found: GITHUB_TOKEN. Please configure them in Settings > Credentials.",
		"state", js.Obj(
			"failedKeys", []any{},
			"injected", []any{"SHEAF_TOKEN"},
			"notFound", []any{"GITHUB_TOKEN"},
			"success", false,
		),
		"success", true,
	)
	if got := UpdateFailedCredentialInjections(nil, partialNotFoundCall, partialNotFoundOutcome); got != nil {
		t.Fatalf("expected partial notFound not to record a block, got %v", got)
	}

	// unsupportedInSandbox must not record a block either.
	unsupportedCall := js.Obj(
		"apiName", "injectCredsToSandbox",
		"arguments", `{"keys":["HEADER_AUTH"]}`,
		"id", "call-5",
		"identifier", "lobe-creds",
	)
	unsupportedOutcome := js.Obj(
		"content", "Not supported in sandbox: HEADER_AUTH.",
		"error", js.Obj("message", "Not supported in sandbox: HEADER_AUTH.", "type", "InjectCredentialsFailed"),
		"state", js.Obj(
			"failedKeys", []any{"HEADER_AUTH"},
			"injected", []any{},
			"unsupportedInSandbox", []any{"HEADER_AUTH"},
			"success", false,
		),
		"success", false,
	)
	if got := UpdateFailedCredentialInjections(nil, unsupportedCall, unsupportedOutcome); got != nil {
		t.Fatalf("expected unsupportedInSandbox not to record a block, got %v", got)
	}

	// Persisted notFound message should not advise retrying injectCredsToSandbox.
	legacyNotFoundLedger := js.Obj(
		"GITHUB_TOKEN", js.Obj(
			"errorType", "InjectCredentialsFailed",
			"message", "Not found: GITHUB_TOKEN. Please configure them in Settings > Credentials.",
		),
	)
	runCmd := js.Obj("apiName", "runCommand", "arguments", `{"command":"gh status"}`, "identifier", "lobe-cloud-sandbox")
	legacyBlock := CredentialInjectionBlock(legacyNotFoundLedger, runCmd)
	if legacyBlock == nil {
		t.Fatalf("expected persisted ledger entry to produce a block")
	}
	legacyContent := js.String(legacyBlock.Get("content"))
	if !strings.Contains(legacyContent, "not configured") || strings.Contains(legacyContent, "Retry injectCredsToSandbox") {
		t.Fatalf("expected not-found guidance without retry hint, got %q", legacyContent)
	}
}
