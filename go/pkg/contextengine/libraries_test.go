package contextengine

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestAQuestionHoldsNoLibraryTextUnderEitherName(t *testing.T) {
	same := func(name string) string { return name }
	renamed := func(name string) string {
		if name == "lobe-user-interaction" {
			return "builtin-user-interaction"
		}
		return name
	}
	for _, name := range []string{"builtin-user-interaction", "lobe-user-interaction"} {
		call, err := js.Parse(`{"apiName":"askUserQuestion","identifier":"` + name + `"}`)
		if err != nil {
			t.Fatal(err)
		}
		if !withoutLibraryText(call, same) || !withoutLibraryText(call, renamed) {
			t.Errorf("a question of %s counts as text of a library", name)
		}
	}
}
