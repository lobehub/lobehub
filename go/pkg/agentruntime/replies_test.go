package agentruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const testNow = "2026-03-04T05:06:07.089Z"

var testClock = js.ParseDate(testNow)

func outputOf(value any) *Output {
	o := js.AsObject(value)
	return &Output{
		Content: js.AsString(o.Get("content")), Thinking: js.AsString(o.Get("thinkingContent")),
		ContentParts: array(o.Get("contentParts")), ReasoningParts: array(o.Get("reasoningParts")),
		HasContentImages: o.Get("hasContentImages") == true, HasReasoningImages: o.Get("hasReasoningImages") == true,
		Reasoning: js.AsObject(o.Get("reasoning")), ToolCalls: array(o.Get("toolCalls")), Calls: array(o.Get("toolsCalling")),
		Usage: js.AsObject(o.Get("usage")), Speed: js.AsObject(o.Get("speed")), PromptCache: js.AsObject(o.Get("promptCache")),
		UsageEstimated: o.Get("usageEstimated") == true, Salvaged: o.Get("answerSalvagedFromReasoning") == true,
		FinishReason: js.AsString(o.Get("finishReason")), ImageList: array(o.Get("imageList")), Grounding: o.Get("grounding"),
		ExecutionSite: js.AsString(o.Get("executionSite")), ObservationID: js.AsString(o.Get("observationId")), TraceID: js.AsString(o.Get("traceId")),
	}
}

func usageOf(in *js.Object) Usage {
	return Usage{js.AsObject(in.Get("usage")), js.AsObject(in.Get("cost"))}
}

func orUndefined(o *js.Object) any {
	if o == nil {
		return js.Undefined
	}
	return o
}

func limitsOf(state *js.Object, calls []any, finishReason string) (Limits, []any) {
	limits := LimitCalls(calls, EffectiveManifests(state), js.AsObject(state.Get("toolCallRepeatGuard")), array(state.Get("messages")), finishReason == "abort")
	refused := []any{}
	for _, over := range limits.Refused {
		entry := js.Obj("id", over.ID)
		if over.Stale {
			entry.Set("kind", "stale")
		}
		refused = append(refused, entry.Set("limit", over.Limit))
	}
	return limits, refused
}

func TestReplies(t *testing.T) {
	compare(t, "replies", map[string]answer{
		"limits": func(in *js.Object) (any, error) {
			limits, refused := limitsOf(js.AsObject(in.Get("state")), array(in.Get("calls")), js.AsString(in.Get("finishReason")))
			var stop any
			if limits.Stop != "" {
				stop = limits.Stop
			}
			return js.Obj("guard", limits.Guard, "refused", refused, "stop", stop), nil
		},
		"failures": func(in *js.Object) (any, error) {
			guard, noted, step := js.AsObject(in.Get("guard")), []any{}, []ToolOutcome{}
			for _, item := range array(in.Get("results")) {
				call, result := js.AsObject(get(item, "call")), js.AsObject(get(item, "result"))
				noted = append(noted, NoteFailure(guard, call, result))
				success := js.Truthy(result.Get("success"))
				outcome := ToolOutcome{Call: call, Success: success}
				if success {
					if noop := NoopOf(call, result); noop != "" {
						outcome.Noop = noop
					} else {
						outcome.ResultHash = ResultHashOf(result)
					}
				} else {
					outcome.Error = ErrorOf(result)
				}
				step = append(step, outcome)
			}
			after := any(CountFailures(guard, step))
			if js.AsObject(after) == nil {
				after = nil
			}
			return js.Obj("guard", after, "noted", noted), nil
		},
		"signature":   func(in *js.Object) (any, error) { return signature(in), nil },
		"resetLimits": func(in *js.Object) (any, error) { return orUndefined(ResetLimits(js.AsObject(in.Get("guard")))), nil },
		"repeatContext": func(in *js.Object) (any, error) {
			return orUndefined(RepeatGuardAdditionalContext(js.AsObject(in.Get("guard")))), nil
		},
		"afterCompaction": func(in *js.Object) (any, error) {
			return orUndefined(RefreshRepeatGuardAfterCompaction(js.AsObject(in.Get("guard")))), nil
		},
		"final": func(in *js.Object) (any, error) {
			state, output := js.AsObject(in.Get("state")), outputOf(in.Get("output"))
			limits, refused := limitsOf(state, output.Calls, output.FinishReason)
			if limits.Stop != "" {
				stopped := output.Stopped(limits.Stop)
				output = &stopped
			}
			attempts := 1
			if n := number(in.Get("attempts")); n > 0 {
				attempts = int(n)
			}
			work := WorkAnchor(output, "op", js.AsString(get(state, "origin", "sourceMessageId")), array(state.Get("messages")))
			used := usageOf(state).AddModelCall("p", "m", output.Usage, attempts, testNow)
			return js.Obj(
				"update", FinalMessage(output, js.AsObject(in.Get("contextAccounting")), work),
				"guard", limits.Guard,
				"usage", used.Usage, "cost", orUndefined(used.Cost), "refused", refused,
			), nil
		},
		"interrupted": func(in *js.Object) (any, error) {
			if update := InterruptedMessage(outputOf(in.Get("output")), js.AsObject(in.Get("contextAccounting"))); update != nil {
				return update, nil
			}
			return nil, nil
		},
		"toolUsage": func(in *js.Object) (any, error) {
			used := usageOf(in).AddToolCall(js.AsString(in.Get("toolName")), number(in.Get("executionTime")), in.Get("success") == true, number(in.Get("toolCost")), testNow)
			return js.Obj("cost", orUndefined(used.Cost), "usage", used.Usage), nil
		},
		"compressionUsage": func(in *js.Object) (any, error) {
			return usageOf(in).AddCompression(number(in.Get("durationMs"))).AddCompression(7).Usage, nil
		},
		"resultMetadata": func(in *js.Object) (any, error) {
			return js.Obj("blocked", IsBlocked(in), "metadata", ResultMetadata(in)), nil
		},
	})
}

func TestCompactedRereadAllowedWithStuckCompanion(t *testing.T) {
	reread := js.Obj("apiName", "read", "arguments", `{"path":"spec.md"}`, "id", "rr0", "identifier", "files")
	rereadSig := resultKey(reread)
	visibleMsg := []any{js.Obj(
		"content", "spec body",
		"id", "m-spec",
		"plugin", reread,
		"role", "tool",
		"tool_call_id", "rr0",
	)}
	staleEntry := js.Obj(
		rereadSig, js.Obj("hash", hashResult("spec body", nil), "novel", 1.0, "resultKey", "m-spec", "stale", 2.0),
	)

	cases := []struct {
		name  string
		guard *js.Object
		calls []any
	}{
		{
			name: "error_streak",
			guard: js.Obj(
				"counts", js.Obj(),
				"errorStreaks", js.Obj(`["files","write"]`, js.Obj(
					"anyCount", 20.0, "anyUninterrupted", 20.0, "count", 20.0, "error", "boom", "uninterrupted", 20.0,
				)),
				"novelResults", 1.0,
				"staleResults", staleEntry,
			),
			calls: []any{
				js.Obj("apiName", "write", "arguments", `{"n":99}`, "id", "w1", "identifier", "files"),
				js.Obj("apiName", "read", "arguments", `{"path":"spec.md"}`, "id", "rr1", "identifier", "files"),
			},
		},
		{
			name: "noop_loop",
			guard: js.Obj(
				"counts", js.Obj(),
				"noopStreaks", js.Obj(`["lobe-activator","activateTools"]`, js.Obj(
					"count", 6.0, "reason", "already_active", "uninterrupted", 6.0,
				)),
				"novelResults", 1.0,
				"staleResults", staleEntry,
			),
			calls: []any{
				js.Obj("apiName", "activateTools", "arguments", `{"n":99}`, "id", "a1", "identifier", "lobe-activator"),
				js.Obj("apiName", "read", "arguments", `{"path":"spec.md"}`, "id", "rr2", "identifier", "files"),
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stopped := LimitCalls(tc.calls, js.Obj(), tc.guard, visibleMsg, false)
			if stopped.Stop == "" {
				t.Fatalf("expected stop while cached read is visible, got none")
			}
			allowed := LimitCalls(tc.calls, js.Obj(), tc.guard, nil, false)
			if allowed.Stop != "" {
				t.Fatalf("expected compacted reread to bypass stop, got %q", allowed.Stop)
			}
		})
	}
}
