package provider

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/png"
	"slices"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

type heldAssets map[Use]Asset

func (h heldAssets) Asset(_ string, need Need) (Asset, bool) {
	asset, ok := h[need.Use]
	return asset, ok
}

func (h heldAssets) Inline(string, []byte) (Asset, bool) { return Asset{}, false }

func mediaCall(apiType, model, kind string, assets Assets) *Call {
	part := js.Obj("type", kind, kind, js.Obj("url", "https://files.example/a"))
	return &Call{
		Payload: js.Obj("model", model, "messages", []any{js.Obj("role", "user", "content", []any{part})}),
		Route:   Route{Provider: apiType, APIType: apiType, APIKey: "k", Options: js.Obj()},
		Env:     func(string) (*string, bool) { return nil, true },
		Assets:  assets, Version: "1",
	}
}

// A file that did not arrive is the error the TypeScript runtime names it.
func TestFileErrors(t *testing.T) {
	failed := heldAssets{Content: {Err: errors.New("Fetch failed: gone")}, Picture: {Err: errors.New("Fetch failed: gone")}, Headers: {Head: &Head{}}}
	large := heldAssets{Content: {Err: ErrTooLarge}, Picture: {Err: ErrTooLarge}, Headers: {Head: &Head{}}}
	long := heldAssets{Content: {Source: &Media{Data: make([]byte, 20*megabyte+1)}}}
	limit := "Remote binary exceeds the 104857600-byte download limit"
	for _, test := range []struct {
		api, model, kind string
		assets           Assets
		kindOf, message  string
	}{
		{"anthropic", "claude-sonnet-4-5", "image_url", failed, "ProviderBizError", "Fetch failed: gone"},
		{"anthropic", "claude-sonnet-4-5", "image_url", large, "InputFileTooLarge", limit},
		{"bedrock", "claude-sonnet-4-5", "image_url", large, "Error", limit},
		{"google", "gemini-3-pro", "image_url", failed, "ProviderBizError", "Fetch failed: gone"},
		{"openai", "gpt-4o", "audio_url", failed, "AgentRuntimeError", "Fetch failed: gone"},
		{"openai", "gpt-4o", "audio_url", long, "InputFileTooLarge", "Remote binary exceeds the 20971520-byte download limit"},
	} {
		_, err := Convert(mediaCall(test.api, test.model, test.kind, test.assets))
		var refused *RefusedError
		if !errors.As(err, &refused) || refused.Type != test.kindOf || refused.Message != test.message {
			t.Errorf("%s %s: got %v", test.api, test.kind, err)
		}
	}
}

// Gemini may take the link, so the file itself is not asked for until its
// headers are known.
func TestLinkBeforeContent(t *testing.T) {
	_, err := Convert(mediaCall("google", "gemini-3-pro", "image_url", heldAssets{}))
	var missing *MissingError
	if !errors.As(err, &missing) || len(missing.Inputs) != 1 || missing.Inputs[0] != "assets[https://files.example/a].head" {
		t.Fatalf("got %v", err)
	}
}

// A gateway of the user's own is a route of its own: which API a model uses is
// the gateway's rule, not the one of the OpenAI runtime it forwards to.
func TestGatewayModelsUseResponses(t *testing.T) {
	for _, gateway := range []string{"aihubmix", "newapi", "lobebase", "opencodezen"} {
		for model, path := range map[string]string{
			"gpt-4o-2024-11-20": "/v1/responses", "o3-mini": "/v1/responses", "gpt-image": "/v1/chat/completions", "qwen-max": "/v1/chat/completions",
		} {
			call := mediaCall(gateway, model, "text", nil)
			call.Route.Options = js.Obj("baseURL", "https://relay.test/v1")
			sent, err := Convert(call)
			if err != nil || !strings.HasSuffix(sent.URL, path) {
				t.Errorf("%s %s: %v %v", gateway, model, sent, err)
			}
		}
	}
}

// inlined remembers the images that a conversion asks to be made smaller.
type inlined struct {
	heldAssets
	seen [][]byte
}

func (i *inlined) Inline(_ string, data []byte) (Asset, bool) {
	i.seen = append(i.seen, data)
	return Asset{Sent: &Media{MIME: "image/png", Data: []byte("smaller")}}, true
}

// Buffer.from reads base64 with spaces and with the alphabet for addresses.
func TestInlineImagesLikeBuffer(t *testing.T) {
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewGray(image.Rect(0, 0, 2400, 3))); err != nil {
		t.Fatal(err)
	}
	picture := append(out.Bytes(), 0xFB, 0xEF, 0xBE, 0xFF)
	for name, text := range map[string]string{
		"plain":         base64.StdEncoding.EncodeToString(picture),
		"without end":   base64.RawStdEncoding.EncodeToString(picture),
		"spaces":        " \t" + base64.StdEncoding.EncodeToString(picture)[:40] + " " + base64.StdEncoding.EncodeToString(picture)[40:],
		"for addresses": base64.URLEncoding.EncodeToString(picture),
	} {
		assets := &inlined{}
		call := mediaCall("anthropic", "claude-sonnet-4-5", "image_url", assets)
		call.Payload = js.Obj("model", "claude-sonnet-4-5", "messages", []any{js.Obj("role", "user", "content", []any{
			js.Obj("type", "image_url", "image_url", js.Obj("url", "data:image/png;base64,"+text)),
		})})
		sent, err := Convert(call)
		if err != nil {
			t.Fatal(err)
		}
		if len(assets.seen) != 1 || !bytes.Equal(assets.seen[0], picture) || !bytes.Contains(sent.Body, []byte(base64.StdEncoding.EncodeToString([]byte("smaller")))) {
			t.Errorf("%s: %d bytes were read of %d", name, len(slices.Concat(assets.seen...)), len(picture))
		}
	}
}
