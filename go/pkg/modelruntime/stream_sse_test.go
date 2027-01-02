package modelruntime

import (
	"io"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
)

// Comments keep a call alive. The readers never see them, since some of them
// would lose the event that follows.
func TestCommentsAreHeardAndLeftOut(t *testing.T) {
	const sent = ": a\ndata: 1\n\n: b\n\n:\ndata: 2: \n: é\n\n\nid: 3\n\ndata:4"
	const kept = "data: 1\n\n\ndata: 2: \n\n\nid: 3\n\ndata:4"
	const said = 7 // Lines with something in them, and an end.
	for _, end := range []string{"\n", "\r\n", "\r"} {
		text, want := strings.ReplaceAll(sent, "\n", end), strings.ReplaceAll(kept, "\n", end)
		read := func(body io.Reader) (string, int) {
			var all []byte
			heard := 0
			source := &byteSource{body: body, heard: func() { heard++ }}
			source.serverSent()
			for {
				chunk, err := source.next()
				if err != nil {
					t.Fatal(err)
				}
				if chunk == nil {
					return string(all), heard
				}
				if len(chunk) == 0 {
					t.Error("a read without anything")
				}
				all = append(all, chunk...)
			}
		}
		for at := range len(text) {
			if got, heard := read(io.MultiReader(strings.NewReader(text[:at]), strings.NewReader(text[at:]))); got != want || heard != said {
				t.Errorf("%q cut at %d: %q, %d heard", end, at, got, heard)
			}
		}
		if got, heard := read(iotest.OneByteReader(strings.NewReader(text))); got != want || heard != said {
			t.Errorf("%q byte by byte: %q, %d heard", end, got, heard)
		}
	}
}

func TestEventsAfterComments(t *testing.T) {
	var got []string
	source := &byteSource{body: strings.NewReader(": a\nevent: x\n: b\ndata: 1\ndata: 2\n\n: c\n")}
	if err := serverEvents(source, func(event serverEvent) bool {
		got = append(got, event.Name+"="+event.Data)
		return true
	}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, []string{"x=1\n2"}) {
		t.Errorf("%q", got)
	}
}
