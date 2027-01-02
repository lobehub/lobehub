package modelruntime

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestLongGeminiEventsAreReadOnce(t *testing.T) {
	picture := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte("picture "), 1<<20))
	event := func(part string) string {
		return `data: {"candidates":[{"content":{"parts":[` + part + `]}}]}`
	}
	// The ends of events arrive in halves as well.
	reads := []string{event(`{"text":"a"}`) + "\r\n\r", "\n" + event(`{"text":"b"}`) + "\r", "\r" + event(`{"text":"c"}`) + "\n", "\n"}
	for rest := event(`{"inlineData":{"data":"`+picture+`","mimeType":"image/png"}}`) + "\n\n"; rest != ""; {
		n := min(len(rest), 16<<10)
		reads, rest = append(reads, rest[:n]), rest[n:]
	}
	var readers []io.Reader
	for _, read := range reads {
		readers = append(readers, strings.NewReader(read))
	}
	body := &response{status: 200, header: http.Header{}, source: &byteSource{body: io.MultiReader(readers...)}}
	events := googleEvents{source: body.source}
	var parts []any
	used := allocated(func() {
		if lost := events.read(func() bool { return false }, func(document any) {
			content := get(maybe(get(document, "candidates"), "0"), "content")
			parts = append(parts, maybe(get(content, "parts"), "0"))
		}); lost != nil {
			t.Fatal(lost)
		}
	})
	if len(parts) != 4 {
		t.Fatalf("%d events", len(parts))
	}
	if get(parts[0], "text") != "a" || get(parts[1], "text") != "b" || get(parts[2], "text") != "c" || path(parts[3], "inlineData", "data") != picture {
		t.Error("the events are other ones")
	}
	if used > uint64(20*len(picture)) {
		t.Errorf("%d MiB were allocated for a picture of %d MiB", used>>20, len(picture)>>20)
	}
}
