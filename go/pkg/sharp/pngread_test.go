package picture

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/loop/provider"
)

// A PNG that is broken or unusual gives the bytes of sharp, or is kept when
// sharp fails on it. loop/scripts/record-pngs.mts wrote what sharp does.
func TestBrokenPNGLikeSharp(t *testing.T) {
	defer func(from int64) { rowsFrom = from }(rowsFrom)
	text, err := os.ReadFile("testdata/pngs.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	read, kept := 0, 0
	for line := range strings.Lines(string(text)) {
		var row struct{ Name, SHA256, Source string }
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			t.Fatal(err)
		}
		data, err := base64.StdEncoding.DecodeString(row.Source)
		if err != nil {
			t.Fatal(err)
		}
		if row.SHA256 == "" {
			kept++
		} else {
			read++
		}
		// In memory, and row by row.
		for _, rowsFrom = range []int64{1 << 40, 0} {
			out, step, err := Fit(provider.Media{MIME: "image/png", Data: data}, 20, 1<<30)
			switch {
			case row.SHA256 == "":
				if err == nil || step != Untouched || !bytes.Equal(out.Data, data) {
					t.Errorf("%s: step %d, but sharp fails", row.Name, step)
				}
			case err != nil:
				t.Errorf("%s: %v", row.Name, err)
			case digest(out.Data) != row.SHA256:
				t.Errorf("%s: other bytes", row.Name)
			}
		}
	}
	if read < 100 || kept < 100 {
		t.Errorf("%d files are read and %d are kept", read, kept)
	}
}
