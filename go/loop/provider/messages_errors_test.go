package provider

import (
	"errors"
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Whatever keeps a Messages request from being built is an error of the
// provider, also when the runtime loads the file itself, as Kimi's does.
func TestUnreadableFilesOfMessagesRequests(t *testing.T) {
	for _, c := range []struct{ apiType, model, kind string }{
		{"moonshot", "kimi-k2.6", "video_url"},
		{"moonshot", "kimi-k2.6", "image_url"},
		{"anthropic", "claude-sonnet-5-5", "image_url"},
	} {
		part := js.Obj("type", c.kind, c.kind, js.Obj("url", "file:///a"))
		_, err := Convert(&Call{
			Version: "1", Env: func(string) (*string, bool) { return nil, true },
			Route:   Route{Provider: c.apiType, APIType: c.apiType, APIKey: "k", Options: js.Obj("sdkType", "anthropic")},
			Payload: js.Obj("messages", []any{js.Obj("content", []any{part}, "role", "user")}, "model", c.model),
		})
		var refused *RefusedError
		if !errors.As(err, &refused) || refused.Type != "ProviderBizError" {
			t.Errorf("%s of %s: %v", c.kind, c.model, err)
		}
	}
}
