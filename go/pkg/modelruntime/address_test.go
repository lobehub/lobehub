package modelruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// fetch, which every library of the TypeScript runtime ends in, leaves out the
// port that the scheme implies. A server sees the difference in Host.
func TestAddressesLikeFetch(t *testing.T) {
	for _, test := range []struct{ api, base, want string }{
		{"ollama", "https://Models.test:443", "https://models.test/api/chat"},
		{"ollama", "https://models.test", "https://models.test/api/chat"},
		{"ollama", "http://models.test", "http://models.test/api/chat"},
		{"ollama", "http://models.test:443", "http://models.test:443/api/chat"},
		{"ollama", "https://models.test:8443/a", "https://models.test:8443/a/api/chat"},
		{"openai", "https://models.test:443/v1", "https://models.test/v1/chat/completions"},
		{"openai", "http://models.test:80/v1", "http://models.test/v1/chat/completions"},
		{"openai", "http://models.test:8000/v1", "http://models.test:8000/v1/chat/completions"},
		{"anthropic", "https://[::1]:443", "https://[::1]/v1/messages"},
	} {
		request, err := Convert(&Call{
			Version: "2.1.0",
			Env:     func(string) (*string, bool) { return nil, true },
			Payload: js.Obj("messages", []any{js.Obj("content", "hi", "role", "user")}, "model", "qwen3:14b", "stream", true),
			Route:   Route{APIKey: "k", APIType: test.api, Provider: test.api, Options: js.Obj("baseURL", test.base)},
		})
		if err != nil {
			t.Fatalf("%s at %s: %v", test.api, test.base, err)
		}
		if request.URL != test.want {
			t.Errorf("%s at %s goes to %s, want %s", test.api, test.base, request.URL, test.want)
		}
	}
}
