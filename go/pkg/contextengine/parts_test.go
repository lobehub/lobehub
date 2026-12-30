package contextengine

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func buildParts(t *testing.T, changes ...any) (system, others []Part) {
	t.Helper()
	input := js.Obj(
		"model", "m", "provider", "openai", "enableAgentMode", true, "systemRole", "Answer in {{locale}} and be brief.",
		"messages", []any{js.Obj("id", "1", "role", "user", "content", "hi")},
		"userMemory", js.Obj("memories", js.Obj("persona", js.Obj("narrative", "Prefers short answers."))),
		"skillsConfig", js.Obj("enabledSkills", []any{js.Obj("identifier", "pdf", "name", "pdf", "description", "Reads and writes PDF files")}),
		"toolsConfig", js.Obj("tools", []any{"files"}, "manifests", []any{js.Obj("identifier", "files", "systemRole", "Read before you write.", "api", []any{js.Obj("name", "run")})}),
	)
	for i := 0; i+1 < len(changes); i += 2 {
		input.Set(changes[i].(string), changes[i+1])
	}
	env := Env{Now: time.UnixMilli(1767323045000), LiteralMark: func() string { return "0123456789abcdef01234567" },
		ValidateSources: func(context.Context, []string) ([]string, error) { return nil, nil }}
	out, err := Build(context.Background(), input, env)
	if err != nil {
		t.Fatal(err)
	}
	system, others = out.Parts()
	sent := string(js.Stringify(out.Messages))
	for _, part := range slices.Concat(system, others) {
		if quoted := string(js.Stringify(part.Text)); !strings.Contains(sent, quoted[1:len(quoted)-1]) {
			t.Errorf("%s is not in the request: %s", part.Source, part.Text)
		}
	}
	return system, others
}

func partOf(parts []Part, source string) *Part {
	if i := slices.IndexFunc(parts, func(p Part) bool { return p.Source == source }); i >= 0 {
		return &parts[i]
	}
	return nil
}

func TestPartsAreWhereTheProvidersPutThem(t *testing.T) {
	system, others := buildParts(t)
	if part := partOf(system, "SystemRoleInjector"); part == nil || part.Text != "Answer in en-US and be brief." {
		t.Errorf("the role: %+v", part)
	}
	if part := partOf(system, "SkillContextProvider"); part == nil || partOf(part.Items, "pdf") == nil {
		t.Errorf("the skills: %+v", part)
	}
	if partOf(system, "ToolSystemRoleProvider") == nil || partOf(others, "UserMemoryInjector") == nil {
		t.Errorf("system %+v, others %+v", system, others)
	}
}

// Context replay keeps the system message as it is and sends what can change
// as messages of its own.
func TestPartsFollowWhatContextReplayMoves(t *testing.T) {
	system, others := buildParts(t, "contextReplay", js.Obj("invocationId", "a", "sessionKey", "s"))
	if partOf(system, "SystemRoleInjector") == nil {
		t.Errorf("the role left the system message: %+v", system)
	}
	for _, source := range []string{"SkillContextProvider", "ToolSystemRoleProvider", "UserMemoryInjector"} {
		if partOf(system, source) != nil || partOf(others, source) == nil {
			t.Errorf("%s is not counted where it is sent: system %+v, others %+v", source, system, others)
		}
	}
	if part := partOf(others, "SkillContextProvider"); part != nil && partOf(part.Items, "pdf") == nil {
		t.Errorf("the skills lost their names: %+v", part)
	}
}

func TestPartsLeaveOutWhatADocumentReplaced(t *testing.T) {
	document := js.Obj("id", "d", "filename", "rules.md", "policyLoad", "always", "loadPosition", "system-replace",
		"content", strings.Repeat("These rules are longer than all that they replace. ", 100))
	for _, replay := range []any{js.Undefined, js.Obj("invocationId", "a", "sessionKey", "s")} {
		system, _ := buildParts(t, "agentDocuments", []any{document}, "contextReplay", replay)
		if len(system) != 1 || system[0].Source != "AgentDocumentSystemReplaceInjector" {
			t.Errorf("parts of the replaced system message: %+v", system)
		}
	}
}
