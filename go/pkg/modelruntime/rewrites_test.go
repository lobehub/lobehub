package modelruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestRewrites(t *testing.T) {
	id, none := "scoped", ""
	defaults := []BodyDefault{{Path: "/chat/completions", Key: "vendor", Value: js.Obj("a", 1.0, "b", 2.0)}}
	for _, c := range []struct {
		name, url, in, want string
		rewrites            Rewrites
	}{
		{"replaces the user", "https://x/v1/messages", `{"metadata":{"user_id":"u","k":1},"z":0}`, `{"metadata":{"k":1,"user_id":"scoped"},"z":0}`, Rewrites{MetadataUserID: &id}},
		{"removes the user", "https://x/v1/messages", `{"metadata":{"user_id":"u"},"z":0}`, `{"z":0}`, Rewrites{MetadataUserID: &none}},
		{"leaves other paths", "https://x/v1/responses", `{"metadata":{"user_id":"u"}}`, `{"metadata":{"user_id":"u"}}`, Rewrites{MetadataUserID: &id}},
		{"keeps set values", "https://x/v1/chat/completions?q=1", `{"m":1,"vendor":{"b":3,"c":4}}`, `{"m":1,"vendor":{"a":1,"b":3,"c":4}}`, Rewrites{BodyDefaults: defaults}},
		{"adds defaults", "https://x/v1/chat/completions", `{"m":1}`, `{"m":1,"vendor":{"a":1,"b":2}}`, Rewrites{BodyDefaults: defaults}},
	} {
		value, err := js.Parse(c.in)
		if err != nil {
			t.Fatal(err)
		}
		if got := string(js.Stringify(c.rewrites.apply(c.url, js.AsObject(value)))); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}
