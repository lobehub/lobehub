package tracing

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strconv"

	"github.com/klauspost/compress/zstd"
)

// source is what a snapshot is made of.
type source struct {
	about *about
	// newest is nil when nothing was published.
	newest *publication
	// received is how many steps the engine recorded, stored or not.
	received uint64
	// end is nil while the turn goes on.
	end     *ending
	results []result
}

// result is something that belongs to a turn and arrived after its end.
type result struct {
	id     string
	events []json.RawMessage
}

// span is a range of step indices.
type span [2]uint64

func addTo(spans []span, index uint64) []span {
	if n := len(spans); n > 0 && spans[n-1][1]+1 == index {
		spans[n-1][1] = index
		return spans
	}
	return append(spans, span{index, index})
}

type snapshotWriter struct {
	loader
	out *bufio.Writer
	// last is held back, because results that arrive late belong to it.
	last  object
	steps int

	known *links
	// lost are the steps that are not in the snapshot, whole the lists of
	// messages that can still be read.
	lost                map[uint64]bool
	whole               map[string]bool
	missing, unresolved []span
	gaps                int
	started             float64
	cost, tokens        float64
	retries             []byte
}

// writeSnapshot streams a trace in the format of the previous engine, an
// ExecutionSnapshot. It needs memory for one segment, however long the turn was.
// A stored object that is gone or damaged costs its steps, and never the rest.
// It returns the number of steps that are missing.
func writeSnapshot(ctx context.Context, objects *segments, src *source, out io.Writer) (int, error) {
	l := newLibrary(ctx, objects, src.about.Root)
	if err := l.open(src.newest, ""); err != nil {
		return 0, err
	}
	z, err := zstd.NewWriter(out, zstd.WithEncoderConcurrency(1))
	if err != nil {
		return 0, err
	}
	defer func() { _ = z.Close() }()
	w := snapshotWriter{loader: loader{library: l}, out: bufio.NewWriterSize(z, 64<<10), known: newLinks(), lost: map[uint64]bool{}, whole: map[string]bool{}}
	if _, err = w.out.WriteString(`{"steps":[`); err != nil {
		return 0, err
	}
	total := max(l.doc.Archive.Received, src.received)
	for from := uint64(1); from <= total; from += pageWidth {
		page, err := l.leaf(from)
		if err != nil && !gone(err) {
			return 0, err
		}
		for seq := from; seq <= total && seq < from+pageWidth; seq++ {
			if err := w.add(page, seq); err != nil {
				return 0, err
			}
		}
	}
	if err = w.finish(src, total); err != nil {
		return 0, err
	}
	if err = w.out.Flush(); err != nil {
		return 0, err
	}
	return w.gaps, z.Close()
}

func (w *snapshotWriter) add(page leaf, seq uint64) error {
	if err := w.library.ctx.Err(); err != nil {
		return err
	}
	e, ok := page[seq]
	complete := true
	if ok && e.Pool != nil {
		_, err := w.known.add(seq, e.Pool)
		complete = err == nil
	}
	raw, err := []byte(nil), errMissing
	if ok {
		raw, err = w.step(e)
	}
	if err != nil && !gone(err) {
		return err
	}
	var fields object
	if err == nil {
		if fields, err = parseObject(raw); err != nil {
			err = errCorrupt
		}
	}
	if err != nil {
		w.missing, w.gaps = addTo(w.missing, seq-1), w.gaps+1
		w.lost[seq] = true
		return nil
	}
	if e.Pool != nil && !w.readable(e.Pool) {
		complete = false
	}
	if !complete {
		w.unresolved = addTo(w.unresolved, seq-1)
	}
	w.mark(&fields, e, complete)
	if err = w.flush(); err != nil {
		return err
	}
	w.last = fields
	return nil
}

func (w *snapshotWriter) kept(ref string) bool {
	one, ok := w.known.owners[ref]
	return ok && !w.lost[one.seq]
}

// readable reports whether the snapshot has all that a step refers to. A value
// that is lost can still have an entry that names its owner.
func (w *snapshotWriter) readable(idx *poolIndex) bool {
	complete := !slices.ContainsFunc(idx.Inputs, func(ref string) bool { return !w.kept(ref) })
	if idx.Output == "" {
		return complete
	}
	if idx.List == nil {
		return complete && w.whole[idx.Output]
	}
	whole := idx.List.Base == "" || w.whole[idx.List.Base]
	for _, ref := range idx.List.Refs {
		whole = whole && w.kept(ref)
	}
	w.whole[idx.Output] = whole
	return complete && whole
}

// mark sums up what the step cost, and tells the readers of the previous engine
// whether the request of the step can be read.
func (w *snapshotWriter) mark(fields *object, e entry, complete bool) {
	number := func(name string) float64 {
		n, _ := strconv.ParseFloat(string(fields.get(name)), 64)
		return n
	}
	if w.started == 0 {
		w.started = number("startedAt")
	}
	w.cost, w.tokens = w.cost+number("totalCost"), w.tokens+number("totalTokens")
	w.retries = fields.get("externalRetryCount")
	turn, err := parseObject(fields.get("turn"))
	if err != nil {
		return
	}
	switch {
	case !complete:
		// They refuse a file with references that lead nowhere, except for a step
		// that says so.
		turn.set("inputSource", []byte(`"missing"`))
	case e.Kind == "call_llm" && fields.get("contextEngine") == nil && turn.get("inputSource") == nil && !asked(turn.get("llmCalls")):
		// With a schema they expect a request. This step made none.
		turn.remove("schema")
	default:
		return
	}
	fields.set("turn", turn.bytes())
}

// asked reports whether the step asked the model for a reply, and not only for a
// summary.
func asked(calls []byte) bool {
	var rows []struct {
		Strategy string `json:"strategy"`
	}
	_ = json.Unmarshal(calls, &rows)
	for _, row := range rows {
		if row.Strategy == "" {
			return true
		}
	}
	return false
}

func (w *snapshotWriter) flush() error {
	if w.last == nil {
		return nil
	}
	if w.steps > 0 {
		if err := w.out.WriteByte(','); err != nil {
			return err
		}
	}
	w.steps++
	_, err := w.out.Write(w.last.bytes())
	w.last = nil
	return err
}

func appendEvents(step *object, results []result) {
	events := step.get("events")
	for _, one := range results {
		events = join(events, list(one.events))
	}
	if events != nil {
		step.set("events", events)
	}
}

func list(values []json.RawMessage) []byte {
	out := []byte{'['}
	for i, one := range values {
		if i > 0 {
			out = append(out, ',')
		}
		out = append(out, one...)
	}
	return append(out, ']')
}

func encode(value any) []byte {
	var out bytes.Buffer
	e := json.NewEncoder(&out)
	e.SetEscapeHTML(false)
	_ = e.Encode(value)
	return bytes.TrimSpace(out.Bytes())
}

// finish writes what follows the steps, as OperationTraceRecorder.finalize does.
func (w *snapshotWriter) finish(src *source, total uint64) error {
	if w.last != nil {
		appendEvents(&w.last, src.results)
	}
	if err := w.flush(); err != nil {
		return err
	}
	a, h := src.about, &w.library.doc.Archive
	doc := object{}
	set := func(name string, value any) { doc.set(name, encode(value)) }
	started := w.started
	if started == 0 {
		started = float64(a.StartedAt)
	}
	set("agentId", a.Agent)
	if src.end != nil {
		set("completedAt", src.end.CompletedAt)
		set("completionReason", src.end.Reason)
		if len(src.end.Error) > 0 && string(src.end.Error) != "null" {
			doc.set("error", src.end.Error)
		}
	}
	if w.retries != nil {
		doc.set("externalRetryCount", w.retries)
	}
	set("model", a.Model)
	set("operationId", a.Operation)
	set("provider", a.Provider)
	set("startedAt", started)
	set("topicId", a.Topic)
	set("totalCost", w.cost)
	set("totalSteps", w.steps)
	set("totalTokens", w.tokens)
	if src.end != nil && src.end.Cost != nil {
		doc.set("totalCost", src.end.Cost)
	}
	if src.end != nil && src.end.Tokens != nil {
		doc.set("totalTokens", src.end.Tokens)
	}
	set("traceId", a.Operation)
	set("userId", a.User)

	turn, state, reason := object{}, h.State, h.Missing
	if w.gaps > 0 || len(w.unresolved) > 0 {
		state = "incomplete"
		if reason == nil {
			reason = optional(lostSteps)
		}
	}
	add := func(name string, value any) { turn.set(name, encode(value)) }
	add("engine", "go-v1")
	add("state", state)
	add("version", h.Revision)
	add("covered", h.Covered)
	add("received", total)
	if reason != nil {
		add("missingReason", *reason)
	}
	if w.missing != nil {
		add("missingSteps", w.missing)
	}
	if w.unresolved != nil {
		add("unresolvedSteps", w.unresolved)
	}
	if len(src.results) > 0 {
		add("attachedEvents", idsOf(src.results))
	}
	doc.set("turn", turn.bytes())
	_, err := w.out.Write(append([]byte("],"), doc.bytes()[1:]...))
	return err
}

func idsOf(results []result) []string {
	ids := make([]string, len(results))
	for i, one := range results {
		ids[i] = one.id
	}
	return ids
}

// amend copies a finished snapshot and adds the results that it does not have.
// It reports whether there were any. The revision is the one that has them, or 0
// when the recording is gone.
func amend(in io.Reader, results []result, revision uint64, out io.Writer) (bool, error) {
	reader, err := zstd.NewReader(in, zstd.WithDecoderConcurrency(1))
	if err != nil {
		return false, errCorrupt
	}
	defer reader.Close()
	z, err := zstd.NewWriter(out, zstd.WithEncoderConcurrency(1))
	if err != nil {
		return false, err
	}
	defer func() { _ = z.Close() }()
	w := bufio.NewWriterSize(z, 64<<10)
	d := json.NewDecoder(reader)
	expect := func(want json.Token) error {
		got, err := d.Token()
		if err != nil {
			return readFailed(err)
		}
		if got != want {
			return errCorrupt
		}
		return nil
	}
	// This package writes the steps first.
	for _, want := range []json.Token{json.Delim('{'), "steps", json.Delim('[')} {
		if err = expect(want); err != nil {
			return false, err
		}
	}
	if _, err = w.WriteString(`{"steps":[`); err != nil {
		return false, err
	}
	var last json.RawMessage
	first := true
	for d.More() {
		var next json.RawMessage
		if err = d.Decode(&next); err != nil {
			return false, readFailed(err)
		}
		if last != nil {
			if !first {
				_ = w.WriteByte(',')
			}
			if _, err = w.Write(last); err != nil {
				return false, err
			}
			first = false
		}
		last = next
	}
	if err = expect(json.Delim(']')); err != nil {
		return false, err
	}
	doc, err := readFields(d)
	if err != nil {
		return false, readFailed(err)
	}
	turn, err := parseObject(doc.get("turn"))
	if err != nil {
		return false, errCorrupt
	}
	var known []string
	_ = json.Unmarshal(turn.get("attachedEvents"), &known)
	results = slices.DeleteFunc(slices.Clone(results), func(one result) bool { return slices.Contains(known, one.id) })
	if len(results) == 0 {
		return false, nil
	}
	if last != nil {
		step, err := parseObject(last)
		if err != nil {
			return false, errCorrupt
		}
		appendEvents(&step, results)
		if !first {
			_ = w.WriteByte(',')
		}
		if _, err = w.Write(step.bytes()); err != nil {
			return false, err
		}
	}
	turn.set("attachedEvents", encode(append(known, idsOf(results)...)))
	if revision > 0 {
		turn.set("version", encode(revision))
	}
	doc.set("turn", turn.bytes())
	if _, err = w.Write(append([]byte("],"), doc.bytes()[1:]...)); err != nil {
		return false, err
	}
	if err = w.Flush(); err != nil {
		return false, err
	}
	return true, z.Close()
}

// readFailed tells a broken file from one that could not be read to the end.
func readFailed(err error) error {
	var syntax *json.SyntaxError
	if errors.As(err, &syntax) {
		return errCorrupt
	}
	return errUnavailable
}
