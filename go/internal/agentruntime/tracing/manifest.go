package tracing

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

// The index of a recording has format 2 of LobeHub Server: a root, pages with 32
// steps each, and pages of 128 entries for the older revisions, the links and
// the model requests. All of them are named after their content. A revision
// writes the pages it changes and a new root, and nothing else.
const (
	pageWidth      = 32
	directoryWidth = 128
	segmentSteps   = 64
	segmentBytes   = 1 << 20
)

const (
	lostObjects = "stored objects missing"
	lostSteps   = "steps missing"
	lostRecord  = "producer: incomplete"
	conflicting = "a step was recorded twice"
)

// publication is the newest revision. Redis keeps it until the recording is
// cleaned up, so that a recording whose root was deleted can go on.
type publication struct {
	Operation string  `json:"operationId"`
	Root      string  `json:"root"`
	Ref       string  `json:"ref"`
	Revision  uint64  `json:"revision"`
	State     string  `json:"state"`
	Covered   uint64  `json:"coveredSeq"`
	Received  uint64  `json:"receivedSeq"`
	Expected  *uint64 `json:"expectedSeq"`
	Cause     string  `json:"cause,omitempty"`
	Missing   string  `json:"missingReason,omitempty"`
}

type (
	pages map[uint64]string
	leaf  map[uint64]entry

	header struct {
		Operation  string  `json:"operationId"`
		Deployment string  `json:"deploymentId"`
		Epoch      uint64  `json:"epoch"`
		Revision   uint64  `json:"revision"`
		State      string  `json:"state"`
		Cause      *string `json:"cause"`
		Covered    uint64  `json:"coveredSeq"`
		Received   uint64  `json:"receivedSeq"`
		Expected   *uint64 `json:"expectedSeq"`
		Missing    *string `json:"missingReason"`
	}
	completion struct {
		Seq    uint64            `json:"seq"`
		Events []json.RawMessage `json:"events"`
	}
	manifest struct {
		Format       int         `json:"format"`
		LLMCallPages pages       `json:"llmCallPages,omitempty"`
		LLMCallCount uint64      `json:"llmCallCount,omitempty"`
		Archive      header      `json:"archive"`
		Pages        pages       `json:"pages"`
		Links        pages       `json:"links"`
		Versions     pages       `json:"versions"`
		Completion   *completion `json:"completion,omitempty"`
	}
	entry struct {
		Operation string     `json:"operationId"`
		Epoch     uint64     `json:"epoch"`
		Seq       uint64     `json:"seq"`
		Iteration uint32     `json:"iterationNo"`
		Kind      string     `json:"stepType"`
		LLMCall   *string    `json:"llmCallId"`
		Started   string     `json:"startedAt"`
		Completed string     `json:"completedAt"`
		Key       string     `json:"objectKey"`
		Offset    int        `json:"objectOffset"`
		Size      int        `json:"sizeBytes"`
		Digest    string     `json:"digest"`
		Pool      *poolIndex `json:"poolIndex,omitempty"`
	}
)

// ending is what the engine says about the end of a turn.
type ending struct {
	CompletedAt int64           `json:"completedAt"`
	Reason      string          `json:"completionReason"`
	Status      string          `json:"status"`
	Steps       uint64          `json:"steps"`
	Cost        json.RawMessage `json:"totalCost"`
	Tokens      json.RawMessage `json:"totalTokens"`
	Error       json.RawMessage `json:"error"`
	// Lost is set when the turn disappeared, and nobody can say how it ended.
	Lost bool `json:"lost,omitempty"`
}

// update is what one revision adds.
type update struct {
	about      *about
	deployment string
	epoch      uint64
	previous   *publication
	steps      []step
	// gap is set when something was not recorded.
	gap    bool
	end    *ending
	events []json.RawMessage
}

type library struct {
	ctx     context.Context
	objects *segments
	root    string
	doc     manifest
	dirty   map[uint64]leaf
}

func newLibrary(ctx context.Context, objects *segments, root string) *library {
	return &library{ctx: ctx, objects: objects, root: root, dirty: map[uint64]leaf{}}
}

func pageOf(seq, width uint64) uint64 { return (seq-1)/width*width + 1 }

func directoryKey(root, ref string) string { return root + "directory-" + ref + ".json.zst" }

func (l *library) get(key, digest string) ([]byte, error) {
	body, err := l.objects.Get(l.ctx, key)
	if err != nil {
		return nil, err
	}
	raw, err := decompress(body)
	if err != nil || fingerprint(raw) != digest {
		return nil, errCorrupt
	}
	return raw, nil
}

func (l *library) read(ref string, into any) error {
	raw, err := l.get(directoryKey(l.root, ref), ref)
	if err != nil {
		return err
	}
	if json.Unmarshal(raw, into) != nil {
		return errCorrupt
	}
	return nil
}

func (l *library) write(data any) (string, error) {
	raw, err := json.Marshal(data)
	if err != nil {
		return "", err
	}
	ref := fingerprint(raw)
	return ref, l.objects.Put(l.ctx, directoryKey(l.root, ref), compress(raw))
}

// Segments are temporary files, and people may delete them at any time. Such a
// loss is a gap in one trace. It must not hold up what is still to be stored.
func gone(err error) bool { return errors.Is(err, errMissing) || errors.Is(err, errCorrupt) }

// change reads a page that is going to be written again. One that was deleted
// starts over with the steps that follow.
func (l *library) change(ref string, into any) error {
	err := l.read(ref, into)
	if gone(err) {
		l.doc.Archive.Missing = optional(lostObjects)
		return nil
	}
	return err
}

func (l *library) leaf(seq uint64) (leaf, error) {
	base := pageOf(seq, pageWidth)
	if page := l.dirty[base]; page != nil {
		return page, nil
	}
	page := leaf{}
	if ref := l.doc.Pages[base]; ref != "" {
		if err := l.read(ref, &page); err != nil {
			return nil, err
		}
		for n, e := range page {
			if n != e.Seq || pageOf(n, pageWidth) != base || e.Offset < 0 || e.Size <= 0 || !strings.HasPrefix(e.Key, l.root) {
				return nil, errCorrupt
			}
		}
	}
	return page, nil
}

// open reads the root of a revision. When it is gone, the recording goes on
// from what Redis knows.
func (l *library) open(p *publication, deployment string) error {
	fresh := manifest{Format: 2, Pages: pages{}, Links: pages{}, Versions: pages{}, Archive: header{Deployment: deployment, State: "recording"}}
	if p == nil {
		l.doc = fresh
		return nil
	}
	err := l.read(p.Ref, &l.doc)
	if h := l.doc.Archive; err == nil && (l.doc.Format != 2 || h.Revision != p.Revision || h.Operation != p.Operation || l.doc.Pages == nil || l.doc.Links == nil || l.doc.Versions == nil) {
		err = errCorrupt
	}
	if gone(err) {
		l.doc = fresh
		l.doc.Archive = header{Operation: p.Operation, Deployment: deployment, Revision: p.Revision, State: p.State, Cause: optional(p.Cause),
			Covered: p.Covered, Received: p.Received, Expected: p.Expected, Missing: optional(lostObjects)}
		return nil
	}
	return err
}

func (l *library) add(steps []step, epoch uint64) error {
	h := &l.doc.Archive
	var entries []entry
	var plain []byte
	flush := func() error {
		if len(entries) == 0 {
			return nil
		}
		key := l.root + fingerprint(plain) + ".zst"
		if err := l.objects.Put(l.ctx, key, compress(plain)); err != nil {
			return err
		}
		for _, e := range entries {
			e.Key = key
			l.dirty[pageOf(e.Seq, pageWidth)][e.Seq] = e
		}
		entries, plain = entries[:0], plain[:0]
		return nil
	}
	for _, s := range steps {
		page, err := l.leaf(s.seq)
		if gone(err) {
			page, err = leaf{}, nil
			h.Missing = optional(lostObjects)
		}
		if err != nil {
			return err
		}
		digest := fingerprint(s.body)
		if known, ok := page[s.seq]; ok {
			// What was published stays as it is.
			if known.Digest != digest {
				h.Missing = optional(conflicting)
			}
			continue
		}
		if len(entries) == segmentSteps || len(plain) > 0 && len(plain)+len(s.body) > segmentBytes {
			if err = flush(); err != nil {
				return err
			}
		}
		l.dirty[pageOf(s.seq, pageWidth)] = page
		entries = append(entries, entry{
			Operation: h.Operation, Epoch: epoch, Seq: s.seq, Iteration: s.iteration, Kind: s.kind, LLMCall: optional(s.llmCall), Started: dateOf(s.started),
			Completed: dateOf(s.completed), Offset: len(plain), Size: len(s.body), Digest: digest, Pool: s.pool,
		})
		plain = append(plain, s.body...)
		h.Received = max(h.Received, s.seq)
		if s.seq == h.Covered+1 {
			h.Covered = s.seq
		}
	}
	return flush()
}

// addCalls appends the model requests to a list with positions of its own, so
// that a reader can page through them.
func (l *library) addCalls(steps []step) error {
	changed := map[uint64]map[uint64]timing{}
	for _, s := range steps {
		for _, call := range s.calls {
			l.doc.LLMCallCount++
			base := pageOf(l.doc.LLMCallCount, directoryWidth)
			page := changed[base]
			if page == nil {
				page = map[uint64]timing{}
				if ref := l.doc.LLMCallPages[base]; ref != "" {
					if err := l.change(ref, &page); err != nil {
						return err
					}
				}
				changed[base] = page
			}
			page[l.doc.LLMCallCount] = call
		}
	}
	for base, page := range changed {
		ref, err := l.write(page)
		if err != nil {
			return err
		}
		if l.doc.LLMCallPages == nil {
			l.doc.LLMCallPages = pages{}
		}
		l.doc.LLMCallPages[base] = ref
	}
	return nil
}

func (l *library) settle(u *update) {
	h := &l.doc.Archive
	if u.gap && h.Missing == nil {
		h.Missing = optional(lostRecord)
	}
	if u.end != nil && h.Expected == nil {
		h.Expected, h.Cause = &u.end.Steps, optional(u.end.Reason)
	}
	if len(u.events) > 0 && h.Expected != nil {
		l.doc.Completion = &completion{Seq: *h.Expected, Events: u.events}
	}
	switch {
	case h.Expected == nil:
		h.State = "recording"
	case h.Missing != nil:
		h.State = "incomplete"
	case h.Covered != *h.Expected || h.Covered == 0:
		h.State, h.Missing = "incomplete", optional(lostSteps)
	default:
		h.State = "ready"
	}
}

func (l *library) save(previous *publication) error {
	if previous != nil {
		base := pageOf(previous.Revision, directoryWidth)
		older := pages{}
		if ref := l.doc.Versions[base]; ref != "" {
			if err := l.change(ref, &older); err != nil {
				return err
			}
		}
		older[previous.Revision] = previous.Ref
		ref, err := l.write(older)
		if err != nil {
			return err
		}
		l.doc.Versions[base] = ref
	}
	for base, page := range l.dirty {
		ref, err := l.write(page)
		if err != nil {
			return err
		}
		l.doc.Pages[base] = ref
	}
	clear(l.dirty)
	return nil
}

// link checks the references of a finished trace and stores where they lead.
func (l *library) link() error {
	h := &l.doc.Archive
	known, page := newLinks(), map[uint64]link{}
	for from := uint64(1); from <= h.Covered; from += pageWidth {
		steps, err := l.leaf(from)
		if err != nil {
			return err
		}
		for seq := from; seq <= h.Covered && seq < from+pageWidth; seq++ {
			e, ok := steps[seq]
			if !ok {
				return errCorrupt
			}
			if e.Pool != nil {
				if page[seq], err = known.add(seq, e.Pool); err != nil {
					return err
				}
			}
			// Without them a reader looks through the pages of a short trace.
			if h.Covered > directoryWidth && len(page) > 0 && (seq%directoryWidth == 0 || seq == h.Covered) {
				ref, err := l.write(page)
				if err != nil {
					return err
				}
				l.doc.Links[pageOf(seq, directoryWidth)] = ref
				clear(page)
			}
		}
	}
	return nil
}

// publish writes a new revision. Nobody sees it before latest.json names it.
func publish(ctx context.Context, objects *segments, u *update) (*publication, error) {
	l := newLibrary(ctx, objects, u.about.Root)
	if err := l.open(u.previous, u.deployment); err != nil {
		return nil, err
	}
	h := &l.doc.Archive
	h.Operation, h.Epoch = u.about.Operation, max(h.Epoch, u.epoch)
	if err := l.add(u.steps, u.epoch); err != nil {
		return nil, err
	}
	if err := l.addCalls(u.steps); err != nil {
		return nil, err
	}
	if err := l.save(u.previous); err != nil {
		return nil, err
	}
	l.settle(u)
	h.Revision++
	if h.State == "ready" && (u.previous == nil || u.previous.State != "ready") {
		err := l.link()
		if errors.Is(err, errReferences) || gone(err) {
			h.State, h.Missing = "incomplete", optional(errReferences.Error())
			if gone(err) {
				h.Missing = optional(lostObjects)
			}
		} else if err != nil {
			return nil, err
		}
	}
	ref, err := l.write(l.doc)
	if err != nil {
		return nil, err
	}
	p := &publication{Operation: h.Operation, Root: l.root, Ref: ref, Revision: h.Revision, State: h.State, Covered: h.Covered, Received: h.Received, Expected: h.Expected}
	if h.Cause != nil {
		p.Cause = *h.Cause
	}
	if h.Missing != nil {
		p.Missing = *h.Missing
	}
	return p, nil
}

// loader reads stored steps. It keeps the last segment, because they are read in
// their order.
type loader struct {
	library *library
	key     string
	segment []byte
}

func (r *loader) step(e entry) ([]byte, error) {
	if e.Key != r.key {
		raw, err := r.library.get(e.Key, strings.TrimSuffix(strings.TrimPrefix(e.Key, r.library.root), ".zst"))
		if err != nil {
			return nil, err
		}
		r.key, r.segment = e.Key, raw
	}
	if e.Offset > len(r.segment)-e.Size {
		return nil, errCorrupt
	}
	raw := r.segment[e.Offset : e.Offset+e.Size]
	if fingerprint(raw) != e.Digest {
		return nil, errCorrupt
	}
	return raw, nil
}
