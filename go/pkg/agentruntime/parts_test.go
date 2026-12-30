package agentruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestToolPartsGroupTheDefinitionsByTool(t *testing.T) {
	tool := func(name string) any {
		return js.Obj("type", "function", "function", js.Obj("name", name, "description", "does a thing", "parameters", js.Obj()))
	}
	parts := ToolParts([]any{tool("search____query"), tool("files____read"), tool("search____open"), tool("plain")})
	if len(parts) != 3 || parts[0].ID != "search" {
		t.Fatalf("parts %+v", parts)
	}
	if want := tokensOf(tool("search____query")) + tokensOf(tool("search____open")); parts[0].Tokens != want {
		t.Errorf("search has %v tokens, want %v", parts[0].Tokens, want)
	}
	if parts[2].ID != "plain" && parts[1].ID != "plain" {
		t.Errorf("a name without its tool keeps the name: %+v", parts)
	}
}

func TestSystemPartsLeaveTheRestAsOther(t *testing.T) {
	role, skills := "You are a careful reviewer of pull requests.", "<available_skills>\n<skill name=\"pdf\" />\n</available_skills>"
	sum := tokensOf(role) + tokensOf(skills)
	parts := SystemParts([]string{role, skills}, []string{"SystemRoleInjector", "SkillContextProvider"}, sum+7)
	if len(parts) != 3 {
		t.Fatalf("parts %+v", parts)
	}
	var other float64
	for _, p := range parts {
		if p.ID == "other" {
			other = p.Tokens
		}
	}
	if other != 7 {
		t.Errorf("other has %v tokens, want 7", other)
	}
	for i := 1; i < len(parts); i++ {
		if parts[i-1].Tokens < parts[i].Tokens {
			t.Errorf("not largest first: %+v", parts)
		}
	}
}

func TestSystemPartsAreDroppedWhenTheyNoLongerAddUp(t *testing.T) {
	role := "You are a careful reviewer of pull requests."
	if parts := SystemParts([]string{role}, []string{"SystemRoleInjector"}, tokensOf(role)-1); parts != nil {
		t.Errorf("a replaced system message still has parts: %+v", parts)
	}
	if parts := SystemParts(nil, nil, 10); parts != nil {
		t.Errorf("no provider, no parts: %+v", parts)
	}
}
