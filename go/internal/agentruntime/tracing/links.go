package tracing

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

var errReferences = errors.New("incomplete context references")

// poolIndex says which values a step brings and which it refers to, without the
// values themselves. Names and values are hashed.
type poolIndex struct {
	Entries [][2]string `json:"entries"`
	Inputs  []string    `json:"inputs"`
	List    *listNode   `json:"list,omitempty"`
	Output  string      `json:"output,omitempty"`
	// Requests are the values that only the bodies of requests refer to.
	Requests [][2]string `json:"requests,omitempty"`
	Version  int         `json:"version"`
}

type listNode struct {
	Base string   `json:"base,omitempty"`
	Refs []string `json:"refs"`
}

// indexPool returns nil for a step that needs no other one.
func indexPool(fields object) (*poolIndex, error) {
	var ce struct {
		Pool      json.RawMessage   `json:"pool"`
		InputRefs map[string]string `json:"inputRefs"`
		OutputRef string            `json:"outputRef"`
	}
	if raw := fields.get("contextEngine"); raw != nil && json.Unmarshal(raw, &ce) != nil {
		return nil, errReferences
	}
	out := &poolIndex{Version: 1, Entries: [][2]string{}, Inputs: []string{}}
	values, err := entriesOf(ce.Pool)
	if err != nil {
		return nil, err
	}
	for _, f := range values {
		out.Entries = append(out.Entries, [2]string{fingerprint([]byte(f.name)), fingerprint(f.value)})
	}
	if raw := fields.get("turn"); raw != nil {
		turn, err := parseObject(raw)
		if err != nil {
			return nil, err
		}
		more, err := entriesOf(turn.get("pool"))
		if err != nil {
			return nil, err
		}
		for _, f := range more {
			out.Requests = append(out.Requests, [2]string{fingerprint([]byte(f.name)), fingerprint(f.value)})
		}
	}
	if ce.InputRefs == nil && ce.OutputRef == "" && len(out.Entries)+len(out.Requests) == 0 {
		return nil, nil
	}
	byName := func(a, b [2]string) int { return strings.Compare(a[0], b[0]) }
	slices.SortFunc(out.Entries, byName)
	slices.SortFunc(out.Requests, byName)
	for _, ref := range ce.InputRefs {
		out.Inputs = append(out.Inputs, fingerprint([]byte(ref)))
	}
	slices.Sort(out.Inputs)
	if ce.OutputRef == "" {
		return out, nil
	}
	out.Output = fingerprint([]byte(ce.OutputRef))
	if raw := values.get(ce.OutputRef); raw != nil {
		var list listNode
		if json.Unmarshal(raw, &list) != nil || list.Refs == nil || list.Base == ce.OutputRef {
			return nil, errReferences
		}
		if list.Base != "" {
			list.Base = fingerprint([]byte(list.Base))
		}
		for i, ref := range list.Refs {
			list.Refs[i] = fingerprint([]byte(ref))
		}
		out.List = &list
	}
	return out, nil
}

func entriesOf(pool []byte) (object, error) {
	if len(pool) == 0 || string(pool) == "null" {
		return nil, nil
	}
	return parseObject(pool)
}

// link leads from a step to the steps that own what it refers to: [start,
// parent, owners of the messages, owners of the input]. Consecutive lists whose
// messages are their own become one range. So a reader of one step finds all it
// needs without reading the whole history.
type link struct {
	Start, Parent  uint64
	Values, Inputs []uint64
}

func (l link) MarshalJSON() ([]byte, error) {
	return json.Marshal([4]any{l.Start, l.Parent, l.Values, l.Inputs})
}

type (
	owner struct {
		digest string
		seq    uint64
	}
	listOwner struct {
		seq  uint64
		link link
	}
	// links finds the owners of values, step by step.
	links struct {
		owners map[string]owner
		lists  map[string]listOwner
	}
)

func newLinks() *links { return &links{owners: map[string]owner{}, lists: map[string]listOwner{}} }

func (p *links) sources(refs []string, seq uint64) ([]uint64, error) {
	out := []uint64{}
	seen := map[uint64]bool{}
	for _, ref := range refs {
		one, ok := p.owners[ref]
		if !ok || one.seq > seq {
			return nil, errReferences
		}
		if one.seq != seq && !seen[one.seq] {
			out = append(out, one.seq)
			seen[one.seq] = true
		}
	}
	return out, nil
}

func (p *links) add(seq uint64, idx *poolIndex) (link, error) {
	out := link{Start: seq, Values: []uint64{}, Inputs: []uint64{}}
	for _, entry := range idx.Entries {
		known, ok := p.owners[entry[0]]
		if ok && known.digest != entry[1] {
			return out, errReferences
		}
		if !ok {
			p.owners[entry[0]] = owner{entry[1], seq}
		}
	}
	var err error
	if out.Inputs, err = p.sources(idx.Inputs, seq); err != nil || idx.Output == "" {
		return out, err
	}
	if idx.List == nil {
		same, ok := p.lists[idx.Output]
		if !ok {
			return out, errReferences
		}
		out.Parent = same.seq
		return out, nil
	}
	if out.Values, err = p.sources(idx.List.Refs, seq); err != nil {
		return out, err
	}
	if idx.List.Base != "" {
		parent, ok := p.lists[idx.List.Base]
		if !ok || parent.seq >= seq {
			return out, errReferences
		}
		if len(out.Values) == 0 && len(parent.link.Values) == 0 && parent.seq == seq-1 {
			out.Start, out.Parent = parent.link.Start, parent.link.Parent
		} else {
			out.Parent = parent.seq
		}
	}
	p.lists[idx.Output] = listOwner{seq, out}
	return out, nil
}
