package modelclient

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/lobehub/lobehub/go/internal/testutil/testheap"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// The address of a file is a piece of the conversation, which can be very large.
// What is remembered of the file must not keep all of that in memory.
func TestAFileDoesNotKeepItsConversation(t *testing.T) {
	large := drawn(t, 2400, 1200)
	for name, one := range map[string]struct{ api, model string }{
		"a picture that is made smaller": {"anthropic", "claude-sonnet-4-5"},
		"a link that is checked":         {"google", "gemini-3-pro-preview"},
	} {
		t.Run(name, func(t *testing.T) {
			u, _, shelf := library(t, func(out http.ResponseWriter, _ *http.Request) {
				out.Header().Set("Content-Type", "image/png")
				_, _ = out.Write(large)
			})
			address, kept := testheap.Part("https://files/large")
			_, err := u.Call(t.Context(), u.shown(one.api, one.model, "image_url", address), none)
			failureOf(t, err)
			if len(shelf.said) == 0 {
				t.Fatal("nobody asked for the file")
			}
			shelf.said = nil
			if kept(u) {
				t.Error("the conversation is still in memory")
			}
		})
	}
}

// A connection that waits for its next request remembers where it goes.
func TestAConnectionDoesNotKeepAConversation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) { _, _ = out.Write([]byte("text")) }))
	defer server.Close()
	u := newUpstream(t, Config{}, map[string]string{"SSRF_ALLOW_PRIVATE_IP_ADDRESS": "1"})
	defer u.web.media.(*http.Transport).CloseIdleConnections()
	address, kept := testheap.Part(server.URL + "/a")
	if err := u.media.file(t.Context(), address, modelruntime.Need{Limit: 100}).Err; err != nil {
		t.Fatal(err)
	}
	if kept(u) {
		t.Error("the conversation is still in memory")
	}
}
