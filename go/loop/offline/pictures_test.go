package offline

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/loop/provider"
)

func TestOnlyImagesMayDiffer(t *testing.T) {
	p := &Picture{Legacy: &Image{MIME: "image/png"}, Own: Image{MIME: "image/webp"}, legacy: provider.Media{Data: []byte("old")}, own: provider.Media{Data: []byte("new")}}
	o := &ownPictures{list: []*Picture{p}}
	const legacy = `{"model":"m","messages":[{"content":[{"source":{"data":"b2xk","media_type":"image/png","type":"base64"},"type":"image"},{"text":"b2xk","type":"text"}],"role":"user"}]}`
	own := strings.Replace(legacy, `"data":"b2xk","media_type":"image/png"`, `"data":"bmV3","media_type":"image/webp"`, 1)
	for _, test := range []struct{ name, from, to, want string }{
		{"the image", "", "", ""},
		{"its type alone", "image/webp", "image/jpeg", "body.messages[0].content[0].source.data"},
		{"another field of the image", `"type":"base64"`, `"type":"url"`, "body.messages[0].content[0].source.type"},
		{"a text", `"text":"b2xk"`, `"text":"bmV3"`, "body.messages[0].content[1].text"},
		{"the order of fields", `"model":"m",`, "", "body"},
		{"a block more", `"type":"text"}]`, `"type":"text"},{}]`, "body.messages[0].content"},
		{"white space", `{"model"`, `{ "model"`, "the bodies are not plain JSON"},
	} {
		body := strings.Replace(own, test.from, test.to, 1)
		if got := o.difference(&provider.Request{Body: []byte(legacy)}, &provider.Request{Body: []byte(body)}); got != test.want {
			t.Errorf("%s: %q", test.name, got)
		}
	}
	if got := o.difference(&provider.Request{URL: "a"}, &provider.Request{URL: "b"}); got == "" {
		t.Error("another address")
	}
}
