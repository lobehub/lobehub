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
}

func findPart(parts []Part, id string) *Part {
	for i := range parts {
		if parts[i].ID == id {
			return &parts[i]
		}
	}
	return nil
}

func TestSourcePartsLeaveTheRestToTheRest(t *testing.T) {
	role := "You are a careful reviewer of pull requests."
	pdf, sheet := `  <skill name="pdf">Reads and writes PDF files</skill>`, `  <skill name="sheet">Edits spreadsheets</skill>`
	list := "The following skills are installed.\n\n<available_skills>\n" + pdf + "\n" + sheet + "\n</available_skills>"
	sum := tokensOf(role) + tokensOf(list)
	parts := SourceParts([]Source{
		{ID: "SystemRoleInjector", Text: role},
		{ID: "SkillContextProvider", Text: list, Items: []Source{{ID: "pdf", Text: pdf}, {ID: "sheet", Text: sheet}}},
	}, sum+7, "other")
	if len(parts) != 3 {
		t.Fatalf("parts %+v", parts)
	}
	if other := findPart(parts, "other"); other == nil || other.Tokens != 7 {
		t.Errorf("other: %+v", other)
	}
	skills := findPart(parts, "SkillContextProvider")
	if skills == nil || findPart(skills.Children, "pdf") == nil || findPart(skills.Children, "sheet") == nil {
		t.Fatalf("skills are not named: %+v", skills)
	}
	total := 0.0
	for _, child := range skills.Children {
		total += child.Tokens
	}
	if total != skills.Tokens {
		t.Errorf("the skills add up to %v, not %v", total, skills.Tokens)
	}
	for i := 1; i < len(parts); i++ {
		if parts[i-1].Tokens < parts[i].Tokens {
			t.Errorf("not largest first: %+v", parts)
		}
	}
}

func TestSourcePartsNameTheConversationApartFromMemories(t *testing.T) {
	memory := "<user_memory>\nPrefers short answers.\n</user_memory>"
	parts := SourceParts([]Source{{ID: "UserMemoryInjector", Text: memory}}, tokensOf(memory)+40, "conversation")
	if len(parts) != 2 || parts[0].ID != "conversation" || parts[0].Tokens != 40 {
		t.Errorf("parts %+v", parts)
	}
}

func TestSourcePartsAreDroppedWhenTheyNoLongerAddUp(t *testing.T) {
	role := "You are a careful reviewer of pull requests."
	if parts := SourceParts([]Source{{ID: "SystemRoleInjector", Text: role}}, tokensOf(role)-1, "other"); parts != nil {
		t.Errorf("a replaced system message still has parts: %+v", parts)
	}
	if parts := SourceParts(nil, 10, "other"); parts != nil {
		t.Errorf("no source, no parts: %+v", parts)
	}
}
