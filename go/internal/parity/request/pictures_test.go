package request

import (
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func TestOnlyImagesMayDiffer(t *testing.T) {
	p := &Picture{Legacy: &Image{MIME: "image/png"}, Own: Image{MIME: "image/webp"}, legacy: modelruntime.Media{Data: []byte("old")}, own: modelruntime.Media{Data: []byte("new")}}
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
		if got := o.difference(&modelruntime.Request{Body: []byte(legacy)}, &modelruntime.Request{Body: []byte(body)}); got != test.want {
			t.Errorf("%s: %q", test.name, got)
		}
	}
	if got := o.difference(&modelruntime.Request{URL: "a"}, &modelruntime.Request{URL: "b"}); got == "" {
		t.Error("another address")
	}
}

// An image that is kept for its memory is told apart from one that Go cannot
// read, and is no other difference of the request.
func TestKeptPictures(t *testing.T) {
	file := func(size uint32) []byte {
		out := []byte("\x89PNG\r\n\x1a\n")
		head := binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32([]byte("IHDR"), size), size)
		for _, chunk := range [][]byte{append(head, 16, 6, 0, 0, 1), []byte("IDAT\x78\x9c")} {
			out = binary.BigEndian.AppendUint32(out, uint32(len(chunk)-4))
			out = binary.BigEndian.AppendUint32(append(out, chunk...), crc32.ChecksumIEEE(chunk))
		}
		return out
	}
	for size, want := range map[uint32]string{16_383: "memory", 20_000: "pixels", 2_500: "unreadable"} {
		o := &ownPictures{made: map[string]*Picture{}}
		source := modelruntime.Media{MIME: "image/png", Data: file(size)}
		sent := o.fit(source, &modelruntime.Media{MIME: "image/webp", Data: []byte("theirs")})
		p := o.list[0]
		if p.Kept != want || p.Error == "" || p.Source.Width != int(size) || string(sent.Data) != string(source.Data) || *p.SameShape {
			t.Errorf("%d: %+v", size, p)
		}
		request := func(m modelruntime.Media) *modelruntime.Request {
			body := `{"source":{"data":"` + base64.StdEncoding.EncodeToString(m.Data) + `","media_type":"` + m.MIME + `"}}`
			return &modelruntime.Request{Body: []byte(body)}
		}
		if got := o.difference(request(p.legacy), request(*sent)); got != "" {
			t.Errorf("%d: %s", size, got)
		}
	}
}
