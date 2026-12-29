package ledger

import "testing"

// A list that starts again takes away the old entries and writes new ones, some
// of them under the same name.
func TestASaveKeepsWhatItWritesAnew(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.ok(c.Save(f.ctx, Change{Set: map[string][]byte{"row:1": []byte("old"), "row:2": []byte("old")}}))
	f.ok(c.Save(f.ctx, Change{Set: map[string][]byte{"row:1": []byte("new")}, Delete: []string{"row:1", "row:2"}}))
	_, first := c.Parts["row:1"]
	if _, second := c.Parts["row:2"]; !first || second {
		t.Errorf("this worker has %v", c.Parts)
	}
	f.lose(l, "t")
	c = f.claimed(f.worker("other", ""))
	if string(c.Parts["row:1"]) != "new" || c.Parts["row:2"] != nil {
		t.Errorf("the next worker reads %q", c.Parts)
	}
}
