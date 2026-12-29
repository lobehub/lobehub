package contextengine

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
)

func TestHistoryNamesARenamedToolAsItIsOffered(t *testing.T) {
	env := Env{Now: time.UnixMilli(1767323045000), LiteralMark: func() string { return "0123456789abcdef01234567" }}
	named := func(identifier string, renamed any) string {
		plugin := js.Obj("id", "call_1", "identifier", identifier, "apiName", "run", "arguments", "{}", "type", "builtin")
		out, err := Build(context.Background(), js.Obj(
			"model", "m", "provider", "openai", "renamedTools", renamed,
			"capabilities", js.Obj("isCanUseFC", true),
			"messages", []any{
				js.Obj("id", "1", "role", "user", "content", "go"),
				js.Obj("id", "2", "role", "assistant", "content", "", "tools", []any{plugin}),
				js.Obj("id", "3", "role", "tool", "content", "done", "tool_call_id", "call_1", "plugin", plugin),
				js.Obj("id", "4", "role", "user", "content", "again"),
			},
		), env)
		if err != nil {
			t.Fatal(err)
		}
		for _, message := range out.Messages {
			if calls := list(obj(message).Get("tool_calls")); len(calls) == 1 {
				return js.AsString(obj(obj(calls[0]).Get("function")).Get("name"))
			}
		}
		t.Fatalf("no call in %s", js.Stringify(out.Messages))
		return ""
	}
	table := js.Obj("lobe-calculator", "builtin-calculator", "lobe-skills", "builtin-skills")
	for _, tt := range []struct {
		identifier string
		renamed    any
		want       string
	}{
		{"lobe-calculator", table, "builtin-calculator____run"},
		{"builtin-calculator", table, "builtin-calculator____run"},
		{"lobe-other", table, "lobe-other____run"},
		// A LobeHub from before the table had renamed one tool.
		{"lobe-calculator", js.Undefined, "lobe-calculator____run"},
		{"lobe-skills", js.Undefined, "builtin-skills____run"},
	} {
		if got := named(tt.identifier, tt.renamed); got != tt.want {
			t.Errorf("%s: %s, want %s", tt.identifier, got, tt.want)
		}
	}
}

func TestAttachmentsAreReadByEitherName(t *testing.T) {
	for _, tool := range []string{"lobe-attachments", "builtin-attachments", "lobe-other"} {
		e := &engine{params: params{canUseFC: true, toolIDs: []any{tool}}}
		if _, err := e.stages(); err != nil {
			t.Fatal(err)
		}
		if e.canReadAttachment != (tool != "lobe-other") {
			t.Errorf("%s: %v", tool, e.canReadAttachment)
		}
	}
}

// A LobeHub names its own tools as it knows them, and so does what it reads.
func TestAToolIsNamedAsLobeHubNamesIt(t *testing.T) {
	env := Env{Now: time.UnixMilli(1767323045000), LiteralMark: func() string { return "0123456789abcdef01234567" }}
	names := []string{"group-management", "knowledge-base", "page-agent", "skill-store", "calculator"}
	table := js.Obj()
	for _, name := range names {
		table.Set("lobe-"+name, "builtin-"+name)
	}
	build := func(prefix, recorded string, renamed any) string {
		calls := func(agent, id string, call object) []any {
			call.Set("id", id).Set("type", "builtin")
			return []any{
				js.Obj("id", "a"+id, "role", "assistant", "agentId", agent, "content", "", "tools", []any{call}),
				js.Obj("id", "t"+id, "role", "tool", "agentId", agent, "content", "result "+id, "tool_call_id", id, "plugin", call, "pluginState", js.Obj("activatedTools", []any{js.Obj("identifier", recorded+"calculator")})),
			}
		}
		messages := []any{js.Obj("id", "1", "role", "user", "content", "go")}
		messages = append(messages, calls("boss", "speaks", js.Obj("identifier", recorded+"group-management", "apiName", "speak", "arguments", "{}"))...)
		messages = append(messages, calls("me", "reads", js.Obj("identifier", recorded+"knowledge-base", "apiName", "readKnowledge", "arguments", `{"fileIds":["file_1"]}`))...)
		messages = append(messages, calls("me", "activates", js.Obj("identifier", "lobe-activator", "apiName", "activateTools", "arguments", "{}"))...)
		messages = append(messages, js.Obj("id", "9", "role", "user", "content", "https://github.com/acme/skills/tree/main/x and https://skills.example.com/skill"))
		out, err := Build(context.Background(), js.Obj(
			"model", "m", "provider", "openai", "renamedTools", renamed, "messages", messages, "enableAgentMode", true,
			"agentGroup", js.Obj("currentAgentId", "me", "agentMap", js.Obj("me", js.Obj("name", "Me", "role", "participant"), "boss", js.Obj("name", "Boss", "role", "supervisor"))),
			"revokedDocumentReads", []any{js.Obj("documentIds", []any{"file_1"})},
			"skillsConfig", js.Obj("enabledSkills", []any{js.Obj("identifier", "s", "name", "s", "description", "d")}),
			"toolsConfig", js.Obj("tools", []any{prefix + "calculator", prefix + "skill-store", "builtin-skills"}, "manifests", []any{
				js.Obj("identifier", prefix+"skill-store", "api", []any{}),
				js.Obj("identifier", prefix+"calculator", "systemRole", "Calculate.", "api", []any{js.Obj("name", "add")}),
			}),
		), env)
		if err != nil {
			t.Fatal(err)
		}
		return string(js.Stringify(out.Messages))
	}
	before, after := build("lobe-", "lobe-", js.Undefined), build("builtin-", "lobe-", table)
	for _, got := range []string{before, after, build("builtin-", "builtin-", table)} {
		for _, no := range []string{"result speaks", "result reads"} {
			if strings.Contains(got, no) {
				t.Errorf("%q came back in %s", no, got)
			}
		}
	}
	for _, text := range []string{"Skill Store (lobe-skill-store) first", "Activate `lobe-skill-store`", "(`lobe-skill-store`), then", "Usage instructions for the activated tools follow."} {
		if !strings.Contains(before, text) {
			t.Errorf("%q is not in %s", text, before)
		}
		if text = strings.ReplaceAll(text, "lobe-", "builtin-"); !strings.Contains(after, text) {
			t.Errorf("%q is not in %s", text, after)
		}
	}
	for prefix, renamed := range map[string]object{"lobe-": nil, "builtin-": table} {
		e := &engine{env: env}
		if err := e.read(js.Obj("renamedTools", renamed, "messages", []any{})); err != nil {
			t.Fatal(err)
		}
		if got := e.params.disabledTools[0]; got != prefix+"page-agent" {
			t.Errorf("%v is off", got)
		}
	}
}
