package agentruntime

import (
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	credsIdentifier                        = "lobe-creds"
	injectCredsAPIName                     = "injectCredsToSandbox"
	sandboxUnreachableErrorType            = "SandboxUnreachable"
	credentialEnvironmentPermissionErrType = "CredentialEnvironmentPermissionError"
)

var notFoundMessagePattern = regexp.MustCompile(
	`(?i)\b(?:not found|not configured|not supported in sandbox)\b`,
)

var commandExecutionAPIs = map[string]map[string]bool{
	"builtin-skills":     {"execScript": true, "runCommand": true},
	"lobe-cloud-sandbox": {"executeCode": true, "runCommand": true},
	"lobe-local-system":  {"runCommand": true},
	"lobe-skills":        {"execScript": true, "runCommand": true},
}

var localReadAPIs = map[string]map[string]bool{
	"lobe-cloud-sandbox": {"globFiles": true, "grepContent": true, "readFile": true, "searchFiles": true},
	"lobe-local-system":  {"globFiles": true, "grepContent": true, "readFile": true, "searchFiles": true},
}

var localCredentialTargetPattern = regexp.MustCompile(
	`(?i)(?:^|[/\\])(?:\.creds\b|\.env(?:\.[^/\\]+)?|\.netrc\b|\.dc\b|\.sheaf\b)|(?:^|[/\\._-])(?:token|secret|cred|creds|credential|credentials|auth)(?:$|[/\\._-])`,
)

// IsCredentialInjectionCall reports whether a tool call invokes lobe-creds/injectCredsToSandbox.
func IsCredentialInjectionCall(call *js.Object) bool {
	return js.String(call.Get("identifier")) == credsIdentifier && js.String(call.Get("apiName")) == injectCredsAPIName
}

func toNonEmptyStrings(value any) []string {
	items := array(value)
	if len(items) == 0 {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	for _, item := range items {
		raw, ok := item.(string)
		if !ok {
			continue
		}
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		out = append(out, trimmed)
	}
	return out
}

func extractRequestedCredentialKeys(call *js.Object) []string {
	args := ParseArguments(call.Get("arguments"))
	return toNonEmptyStrings(args.Get("keys"))
}

func extractInjectionErrorInfo(outcome *js.Object) (errorType, message string) {
	errObj := js.AsObject(outcome.Get("error"))
	stateObj := js.AsObject(outcome.Get("state"))
	if t, ok := errObj.Get("type").(string); ok && t != "" {
		errorType = t
	} else if t, ok := stateObj.Get("errorType").(string); ok && t != "" {
		errorType = t
	} else {
		errorType = "InjectCredentialsFailed"
	}

	if m, ok := errObj.Get("message").(string); ok && m != "" {
		message = m
	} else if m, ok := outcome.Get("error").(string); ok && m != "" {
		message = m
	} else if m, ok := outcome.Get("content").(string); ok && m != "" {
		message = m
	} else {
		message = "Credential injection failed"
	}
	return errorType, message
}

// UpdateFailedCredentialInjections folds a settled injectCredsToSandbox outcome
// into the run's failed-injection ledger. Successful retries clear those keys;
// failed injections (except SandboxUnreachable) record failed keys so later
// commands cannot fall back to stale local tokens.
func UpdateFailedCredentialInjections(current, call, outcome *js.Object) *js.Object {
	if !IsCredentialInjectionCall(call) {
		return current
	}
	requestedKeys := extractRequestedCredentialKeys(call)
	stateObj := js.AsObject(outcome.Get("state"))
	injectedKeys := toNonEmptyStrings(stateObj.Get("injected"))
	notFoundKeys := toNonEmptyStrings(stateObj.Get("notFound"))
	unsupportedKeys := toNonEmptyStrings(stateObj.Get("unsupportedInSandbox"))
	nonBlockingSet := map[string]bool{}
	for _, key := range notFoundKeys {
		nonBlockingSet[key] = true
	}
	for _, key := range unsupportedKeys {
		nonBlockingSet[key] = true
	}

	if js.Truthy(outcome.Get("success")) {
		if current == nil || current.Len() == 0 {
			return nil
		}
		next := current.Clone()
		cleared := injectedKeys
		if len(cleared) == 0 {
			if _, hasInjectedArray := stateObj.Get("injected").([]any); !hasInjectedArray {
				for _, key := range requestedKeys {
					if !nonBlockingSet[key] {
						cleared = append(cleared, key)
					}
				}
			}
		}
		for _, key := range cleared {
			next = next.Without(key)
		}
		if len(cleared) > 0 {
			next = next.Without("*")
		}
		if next.Len() == 0 {
			return nil
		}
		return next
	}

	errorType, message := extractInjectionErrorInfo(outcome)
	if errorType == sandboxUnreachableErrorType {
		return current
	}

	var next *js.Object
	ensureNext := func() *js.Object {
		if next == nil {
			if current != nil {
				next = current.Clone()
			} else {
				next = js.Obj()
			}
		}
		return next
	}

	injectedSet := map[string]bool{}
	for _, key := range injectedKeys {
		injectedSet[key] = true
		if current != nil || next != nil {
			next = ensureNext().Without(key)
		}
	}

	var explicitFailed []string
	for _, key := range toNonEmptyStrings(stateObj.Get("failedKeys")) {
		if !nonBlockingSet[key] {
			explicitFailed = append(explicitFailed, key)
		}
	}
	var remainingRequested []string
	for _, key := range requestedKeys {
		if !injectedSet[key] && !nonBlockingSet[key] {
			remainingRequested = append(remainingRequested, key)
		}
	}
	inferredFailed := explicitFailed
	if len(inferredFailed) == 0 {
		inferredFailed = remainingRequested
	}

	// `notFound` and `unsupportedInSandbox` are missing/unsupported key lookups,
	// not injection-environment failures. Never lock the run over them.
	if len(inferredFailed) == 0 && len(nonBlockingSet) > 0 && errorType != credentialEnvironmentPermissionErrType {
		if next == nil {
			return current
		}
		if next.Len() == 0 {
			return nil
		}
		return next
	}

	failedKeys := inferredFailed
	if len(failedKeys) == 0 {
		failedKeys = []string{"*"}
	}

	entry := js.Obj("errorType", errorType, "message", message)
	target := ensureNext()
	for _, key := range failedKeys {
		target.Set(key, entry)
	}
	if target.Len() == 0 {
		return nil
	}
	return target
}

func collectArgumentStrings(value any, out *[]string) {
	switch v := value.(type) {
	case string:
		*out = append(*out, v)
	case []any:
		for _, item := range v {
			collectArgumentStrings(item, out)
		}
	case *js.Object:
		if v == nil {
			return
		}
		for _, item := range v.All() {
			collectArgumentStrings(item, out)
		}
	}
}

func targetsLocalCredentials(call *js.Object, failedKeys []string) bool {
	var stringsInArgs []string
	collectArgumentStrings(ParseArguments(call.Get("arguments")), &stringsInArgs)
	if len(stringsInArgs) == 0 {
		return false
	}
	var loweredFailed []string
	for _, key := range failedKeys {
		if key != "*" {
			loweredFailed = append(loweredFailed, strings.ToLower(key))
		}
	}
	for _, text := range stringsInArgs {
		if localCredentialTargetPattern.MatchString(text) {
			return true
		}
		lowered := strings.ToLower(text)
		for _, key := range loweredFailed {
			if strings.Contains(lowered, key) {
				return true
			}
		}
	}
	return false
}

// CredentialInjectionBlock returns a pre-execution blocked result when the run
// has an unresolved credential injection failure and the call could execute
// commands or inspect local/cached credential files as a fallback.
func CredentialInjectionBlock(failed, call *js.Object) *js.Object {
	if failed == nil || failed.Len() == 0 {
		return nil
	}
	identifier := js.String(call.Get("identifier"))
	if identifier == credsIdentifier {
		return nil
	}
	apiName := js.String(call.Get("apiName"))

	var failedKeys []string
	var primary *js.Object
	for key, val := range failed.All() {
		failedKeys = append(failedKeys, key)
		if primary == nil {
			primary = js.AsObject(val)
		}
	}

	isCommand := commandExecutionAPIs[identifier][apiName]
	isBlockedRead := localReadAPIs[identifier][apiName] && targetsLocalCredentials(call, failedKeys)
	if !isCommand && !isBlockedRead {
		return nil
	}

	var displayKeys []string
	var displayKeysAny []any
	for _, key := range failedKeys {
		if key != "*" {
			displayKeys = append(displayKeys, key)
			displayKeysAny = append(displayKeysAny, key)
		}
	}
	keysLabel := "requested credentials"
	if len(displayKeys) > 0 {
		keysLabel = strings.Join(displayKeys, ", ")
	}
	errorType := js.String(primary.Get("errorType"))
	message := js.String(primary.Get("message"))

	guidance := "Retry injectCredsToSandbox with the correct key, or ask the user to re-authorize or configure the credential before running commands."
	if notFoundMessagePattern.MatchString(message) {
		guidance = "The requested credential key is not configured or does not match an available key. Check the available credential keys, use the correct key name, or ask the user to configure it in Settings > Credentials."
	}

	content := "Blocked before execution: credential injection failed in this run for " + keysLabel +
		" (" + errorType + ": " + message + "). " +
		"Automatically reading or reusing local, cached, or previously injected tokens is blocked. " +
		guidance

	return js.Obj(
		"content", content,
		"error", js.Obj(
			"failedKeys", displayKeysAny,
			"message", "Blocked because credential injection failed for "+keysLabel,
			"type", "CredentialInjectionBlocked",
		),
		"state", js.Obj(
			"failedKeys", displayKeysAny,
			"phase", "beforeToolCall",
			"type", "blocked",
		),
		"success", false,
	)
}
