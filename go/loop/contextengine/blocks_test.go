package contextengine

import (
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
)

// The blocks go as `text.replace(block, "")` takes them out.
func TestWithoutSystemContext(t *testing.T) {
	const from, to = systemContextStart, systemContextEnd
	block := js.MustRegexp(`<!-- SYSTEM CONTEXT \(NOT PART OF USER QUERY\) -->[\s\S]*?<!-- END SYSTEM CONTEXT -->`, false)
	for _, s := range []string{
		"", "a", from + to, from + "x" + to, "a" + from + "x\ny" + to + "b", from + "x" + to + "b" + from + "y" + to + "c",
		"a" + from + "x", "a" + to + "b", "a" + to + from + "x", from + from + "x" + to + "b" + to, "é😀" + from + "é" + to + "😀é" + from + "z",
	} {
		want, at := "", 0
		for _, m := range block.All(s) {
			want += js.Slice(s, at, m.Start)
			at = m.End
		}
		if want += js.Slice(s, at, js.Units(s)); withoutSystemContext(s) != want {
			t.Errorf("%q became %q, want %q", s, withoutSystemContext(s), want)
		}
	}
	began := time.Now()
	withoutSystemContext(strings.Repeat("<!-- a long text -->", 1<<20))
	if took := time.Since(began); took > 2*time.Second {
		t.Error("20 MB took", took)
	}
}
