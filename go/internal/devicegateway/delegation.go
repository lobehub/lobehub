package devicegateway

import (
	"bytes"
	"encoding/json"
	"io"
	"slices"
	"strings"
)

const (
	DelegatedNamespace = "lobe-heterogeneous-agent"
	DelegatedTool      = "runAgent"
	maxSafeInteger     = 1<<53 - 1
)

func DelegatedCallID(turn string) string { return "delegate-" + digest([]byte(turn))[:32] }

// A delegated CLI is not a general shell adapter. Only allow the frozen
// host fields, rejecting duplicate and case-insensitive aliases before the
// request can cross a language boundary.
func object(raw []byte, allowed ...string) (map[string]json.RawMessage, bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return nil, false
	}
	fields := map[string]json.RawMessage{}
	for dec.More() {
		tok, err := dec.Token()
		name, ok := tok.(string)
		if err != nil || !ok || !slices.Contains(allowed, name) || fields[name] != nil {
			return nil, false
		}
		var value json.RawMessage
		if dec.Decode(&value) != nil || bytes.Equal(value, []byte("null")) {
			return nil, false
		}
		fields[name] = value
	}
	if tok, err := dec.Token(); err != nil || tok != json.Delim('}') {
		return nil, false
	}
	_, err := dec.Token()
	return fields, err == io.EOF
}

func DelegatedSession(raw []byte) string {
	if len(raw) > 256<<10 {
		return ""
	}
	fields, ok := object(raw, "sessionId", "agentType", "prompt", "model", "resumeSessionId", "systemPrompt", "cwd")
	if !ok {
		return ""
	}
	values := map[string]string{}
	for name, value := range fields {
		var s string
		if json.Unmarshal(value, &s) != nil || strings.IndexByte(s, 0) >= 0 {
			return ""
		}
		values[name] = s
	}
	if !validID(values["sessionId"]) || !validID(values["agentType"]) || strings.TrimSpace(values["prompt"]) == "" {
		return ""
	}
	return values["sessionId"]
}

type DelegatedResult struct {
	Success      bool
	SessionID    string
	SourceSeq    uint64
	FinishReason string
	Watch        bool
}

// Event batches are persisted and acknowledged by the host. The gateway
// journal may retain only the final cursor, never events, errors or prompts.
func ParseDelegatedResult(raw []byte) (DelegatedResult, bool) {
	var result DelegatedResult
	if len(raw) > 4096 {
		return result, false
	}
	fields, ok := object(raw, "success", "content", "state", "executionTimeMs")
	var content string
	if !ok || json.Unmarshal(fields["success"], &result.Success) != nil || json.Unmarshal(fields["content"], &content) != nil || content != "" {
		return result, false
	}
	if elapsed := fields["executionTimeMs"]; elapsed != nil {
		var n uint64
		if json.Unmarshal(elapsed, &n) != nil || n > maxSafeInteger {
			return result, false
		}
	}
	st, ok := object(fields["state"], "completionWatch", "sessionId", "sourceSeq", "finishReason")
	if !ok {
		return result, false
	}
	if watch := st["completionWatch"]; watch != nil {
		result.Watch = true
		return result, len(st) == 1 && result.Success && bytes.Equal(watch, []byte("true"))
	}
	if json.Unmarshal(st["sessionId"], &result.SessionID) != nil || !validID(result.SessionID) || json.Unmarshal(st["sourceSeq"], &result.SourceSeq) != nil || result.SourceSeq > maxSafeInteger || json.Unmarshal(st["finishReason"], &result.FinishReason) != nil {
		return result, false
	}
	switch result.FinishReason {
	case "stop":
		return result, result.Success
	case "error", "interrupted":
		return result, !result.Success
	}
	return result, false
}

func (r record) validDelegation(raw []byte, watch bool) bool {
	if r.Identifier != DelegatedNamespace {
		return true
	}
	result, ok := ParseDelegatedResult(raw)
	return ok && result.Watch == watch && (watch || r.SessionDigest == digest([]byte(result.SessionID)))
}
