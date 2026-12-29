package modelruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// The cases are those of LobeHub's toolUseId.test.ts.

func step(ids ...string) []any {
	calls, results := []any{}, []any{}
	for _, id := range ids {
		calls = append(calls, js.Obj("function", js.Obj("arguments", "{}", "name", "search"), "id", id, "type", "function"))
		results = append(results, js.Obj("content", "result of "+id, "role", "tool", "tool_call_id", id))
	}
	return append([]any{js.Obj("content", "", "role", "assistant", "tool_calls", calls)}, results...)
}

// sentIDs returns the IDs of the calls, and checks that each of them is
// answered by the result of the call it stands for.
func sentIDs(t *testing.T, route Route, model string, messages []any) (ids []string, body *js.Object) {
	t.Helper()
	empty := ""
	request, err := Convert(&Call{
		Version: "1", Route: route,
		Env:     func(string) (*string, bool) { return &empty, true },
		Payload: js.Obj("messages", append([]any{js.Obj("content", "hi", "role", "user")}, messages...), "model", model),
	})
	if err != nil {
		t.Fatal(err)
	}
	value, err := js.Parse(string(request.Body))
	if err != nil {
		t.Fatal(err)
	}
	body = js.AsObject(value)
	var raw []string
	for _, message := range messages {
		for _, call := range toolCalls(js.AsObject(message)) {
			raw = append(raw, js.AsString(js.AsObject(call).Get("id")))
		}
	}
	answers := map[string]string{}
	list, _ := js.AsArray(body.Get("messages"))
	for _, message := range list {
		blocks, _ := js.AsArray(js.AsObject(message).Get("content"))
		for _, item := range blocks {
			switch block := js.AsObject(item); block.Get("type") {
			case "tool_use":
				ids = append(ids, js.AsString(block.Get("id")))
			case "tool_result":
				content, _ := js.AsArray(block.Get("content"))
				answers[js.AsString(block.Get("tool_use_id"))] = js.AsString(js.AsObject(content[0]).Get("text"))
			}
		}
	}
	if len(ids) != len(raw) {
		t.Fatalf("sent %d of %d calls", len(ids), len(raw))
	}
	for i, id := range ids {
		if answers[id] != "result of "+raw[i] {
			t.Errorf("%s stands for %s, but gets %q", id, raw[i], answers[id])
		}
	}
	return ids, body
}

func TestToolUseIDsOfOtherProviders(t *testing.T) {
	const kimi, claude = "functions.search:0", "functions_x2e_search_x3a_0"
	messages := func(kind string, mapping ...any) Route {
		return Route{Provider: kind, APIType: kind, APIKey: "k", Options: js.Obj("modelIdMapping", js.Obj(mapping...))}
	}
	aws := messages("bedrock", "kimi-latest", "anthropic.claude-sonnet-5-5", "kimi-k2.6", "ep-1")
	moonshot := messages("moonshot")
	moonshot.Options.Set("sdkType", "anthropic")
	copilot := messages("githubcopilot")
	for _, c := range []struct {
		name, model string
		route       Route
		id, want    string
	}{
		{"a call of Kimi", "claude-sonnet-5-5", messages("anthropic"), kimi, claude},
		{"an accepted ID", "claude-sonnet-5-5", messages("anthropic"), "toolu_01A-b", "toolu_01A-b"},
		{"other scripts", "claude-sonnet-5-5", messages("anthropic"), "a b调🌍\xed\xa0\xbd", "a_x20_b_x8c03__x1f30d__xd83d_"},
		{"no limit on the length", "claude-sonnet-5-5", messages("anthropic"), string(make([]byte, 3)), "_x0__x0__x0_"},
		{"Moonshot", "kimi-k2.6", moonshot, kimi, kimi},
		{"Kimi Coding Plan", "k2p5", messages("kimicodingplan"), kimi, kimi},
		{"Kimi at an Anthropic provider", "moonshotai/kimi-k3", messages("anthropic"), kimi, kimi},
		{"Kimi in capitals", "KIMI-K3", messages("anthropic"), kimi, kimi},
		{"a letter that only folds to one of Kimi's", "\u212aimi-k3", messages("anthropic"), kimi, claude},
		{"mapped to Claude in capitals", "kimi-latest", messages("anthropic", "kimi-latest", "CLAUDE-SONNET-5-5"), kimi, claude},
		{"mapped to Claude", "kimi-latest", messages("anthropic", "kimi-latest", "claude-sonnet-5-5"), kimi, claude},
		{"mapped to Kimi", "my-model", messages("anthropic", "my-model", "kimi-k2.6"), kimi, kimi},
		{"Kimi mapped to an endpoint", "kimi-k2.6", messages("anthropic", "kimi-k2.6", "ep-20261224-abc"), kimi, kimi},
		{"Kimi mapped to an alias", "kimi-k2.5", messages("anthropic", "kimi-k2.5", "k3"), kimi, kimi},
		{"another model mapped to an endpoint", "my-model", messages("anthropic", "my-model", "ep-20261224-abc"), kimi, claude},
		{"Bedrock", "anthropic.claude-sonnet-5-5", aws, kimi, claude},
		{"Bedrock mapped to Claude", "kimi-latest", aws, kimi, claude},
		{"Bedrock mapped to an endpoint", "kimi-k2.6", aws, kimi, kimi},
		{"Copilot", "claude-sonnet-4.6", copilot, kimi, claude},
	} {
		t.Run(c.name, func(t *testing.T) {
			if ids, _ := sentIDs(t, c.route, c.model, step(c.id)); ids[0] != c.want {
				t.Errorf("sends %q, want %q", ids[0], c.want)
			}
		})
	}
	t.Run("stay apart", func(t *testing.T) {
		ids, _ := sentIDs(t, messages("anthropic"), "claude-sonnet-5-5", step("a.b", "a:b", "a_b", "a b", "调用", "工具"))
		seen := map[string]bool{}
		for _, id := range ids {
			if seen[id] {
				t.Errorf("%q is sent twice", id)
			}
			seen[id] = true
		}
	})
}

// The case is that of LobeHub's index.toolActivation.test.ts.
func TestAnAddedToolFollowsTheCallOfAnotherProvider(t *testing.T) {
	const id = "functions.activateTools:0"
	tool := func(name string) *js.Object {
		return js.Obj("function", js.Obj("name", name, "parameters", js.Obj("type", "object")), "type", "function")
	}
	env := "1"
	request, err := Convert(&Call{
		Version: "1", Route: Route{Provider: "anthropic", APIType: "anthropic", APIKey: "k"},
		Env: func(string) (*string, bool) { return &env, true },
		Options: Options{ToolActivationContext: js.Obj("additions", []any{
			js.Obj("afterToolCallId", id, "names", []any{"readDocument"}),
		})},
		Payload: js.Obj(
			"messages", append([]any{js.Obj("content", "hi", "role", "user")}, step(id)...),
			"model", "claude-sonnet-5-5", "tools", []any{tool("activateTools"), tool("readDocument")},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	body, err := js.Parse(string(request.Body))
	if err != nil {
		t.Fatal(err)
	}
	tools, _ := js.AsArray(js.AsObject(body).Get("tools"))
	sent, _ := js.AsArray(js.AsObject(body).Get("messages"))
	if len(tools) != 1 || js.AsObject(sent[len(sent)-1]).Get("role") != "system" {
		t.Errorf("sends %s", request.Body)
	}
}
