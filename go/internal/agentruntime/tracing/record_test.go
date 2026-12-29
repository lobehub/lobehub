package tracing

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// itemsOf reads the parts that a save would keep.
func itemsOf(t *testing.T, trace *state.Trace) []object {
	t.Helper()
	var out []object
	if trace == nil {
		return nil
	}
	for _, item := range trace.Items {
		raw, err := decompress(item.Body)
		if err != nil {
			t.Fatal(err)
		}
		o, err := parseObject(raw)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, o)
	}
	return out
}

func closing(step int, more ...any) engine.Part {
	return engine.Part{Step: step, Last: true, Fields: js.Obj(more...)}
}

func TestPartsAreKeptUntilTheyAreSaved(t *testing.T) {
	f := setup(t)
	r := f.service().Open(startOf("op"))
	r.Add(closing(0, "n", 1.0))
	if got := itemsOf(t, r.Pending()); len(got) != 1 {
		t.Fatalf("%d parts", len(got))
	}
	// The save failed. What was meant to go with it is gone, the rest is not.
	r.Pending(closing(1, "n", 2.0), engine.Part{Step: 2, End: js.Obj("steps", 2.0)})
	r.Add(closing(1, "n", 3.0))
	pending := r.Pending(engine.Part{Step: 2, End: js.Obj("steps", 3.0)})
	got := itemsOf(t, pending)
	if len(got) != 2 || string(got[0].get("n")) != "1" || string(got[1].get("n")) != "3" || string(pending.End) != `{"steps":3}` {
		t.Fatalf("%d parts, end %s", len(got), pending.End)
	}
	r.Saved(true)
	if r.Pending() != nil {
		t.Fatal("saved twice")
	}
}

// broken is a value that cannot be written.
type broken struct{}

func TestAPartThatCannotBeWrittenIsAGap(t *testing.T) {
	f := setup(t)
	r := f.service().Open(startOf("op"))
	r.Add(engine.Part{Step: 0, Assembly: &engine.Assembly{Input: js.Obj("a", broken{}), Messages: []any{}}})
	r.Add(closing(0, "n", 1.0))
	pending := r.Pending()
	if pending == nil || !pending.Gap || len(pending.Items) != 1 {
		t.Fatalf("%+v", pending)
	}
	r.Saved(true)
	r.Add(closing(1, "n", 1.0))
	if pending = r.Pending(); pending.Gap {
		t.Fatal("one gap counts twice")
	}
}

func TestSecretsAreLeftOut(t *testing.T) {
	f := setup(t)
	r := f.service().Open(startOf("op"))
	r.Add(engine.Part{Fields: js.Obj("events", []any{js.Obj("headers", js.Obj("Set-Cookie", "SECRET"))}, "content", "says apiKey: x")})
	r.Add(engine.Part{Assembly: &engine.Assembly{
		Input:    js.Obj("knowledge", js.Obj("api_key", "SECRET"), "systemRole", "kind"),
		Messages: []any{js.Obj("role", "user", "content", "authorization: is only text")},
		Payload:  js.Obj("tools", []any{js.Obj("parameters", js.Obj("properties", js.Obj("credential", js.Obj("type", "string"))))}),
	}})
	r.Sent(0, "a", []byte(`{"model":"gpt","metadata":{"access_token":"SECRET"}}`))
	r.Add(closing(0, "turn", js.Obj("schema", turnSchema)))
	parts := itemsOf(t, r.Pending())
	var all []byte
	raws := make([][]byte, 0, len(parts))
	for _, part := range parts {
		raws = append(raws, part.bytes())
		all = append(all, part.bytes()...)
	}
	if strings.Contains(string(all), "SECRET") {
		t.Fatalf("%s", all)
	}
	step, err := merge(raws)
	if err != nil {
		t.Fatal(err)
	}
	turn, err := parseObject(step.get("turn"))
	if err != nil {
		t.Fatal(err)
	}
	if string(turn.get("withheld")) != `["events","contextEngine.input.knowledge"]` || string(turn.get("requests")) != `{"a":{"withheld":true}}` {
		t.Fatalf("%s", step.bytes())
	}
	if step.get("content") == nil || !strings.Contains(string(step.get("contextEngine")), `"tools"`) || !strings.Contains(string(step.get("contextEngine")), "is only text") {
		t.Fatalf("too much is left out: %s", step.bytes())
	}
}

// bodyOf puts a request together again as a reader does.
func bodyOf(t *testing.T, pool map[string][]byte, request []byte) string {
	t.Helper()
	parsed, err := js.Parse(string(request))
	if err != nil {
		t.Fatal(err)
	}
	if raw, ok := js.AsObject(parsed).Get("raw").(string); ok {
		return raw
	}
	fields, _ := js.AsArray(js.AsObject(parsed).Get("fields"))
	value := func(ref string) string {
		if pool[ref] == nil {
			t.Fatalf("%s is not there", ref)
		}
		return string(pool[ref])
	}
	var out []string
	for _, one := range fields {
		entry, _ := js.AsArray(one)
		text := ""
		if len(entry) == 3 {
			var items []string
			for ref := entry[1].(string); ref != ""; {
				parsed, _ := js.Parse(value(ref))
				node := js.AsObject(parsed)
				refs, _ := js.AsArray(node.Get("refs"))
				var part []string
				for _, one := range refs {
					part = append(part, value(one.(string)))
				}
				items = append(part, items...)
				ref = js.AsString(node.Get("base"))
			}
			text = "[" + strings.Join(items, ",") + "]"
		} else {
			text = value(entry[1].(string))
		}
		out = append(out, string(js.Stringify(entry[0]))+":"+text)
	}
	return "{" + strings.Join(out, ",") + "}"
}

func TestARequestCanBePutTogetherAgain(t *testing.T) {
	r := newRecorded()
	pool := map[string][]byte{}
	keep := func(o *js.Object) {
		for ref, value := range o.All() {
			if pool[ref] != nil {
				t.Fatalf("%s is stored twice", ref)
			}
			pool[ref] = js.Stringify(value)
		}
	}
	said := []any{js.Obj("role", "system", "content", "<b>&\u2028")}
	stored := 0
	for i, body := range []string{
		`{"model":"gpt","stream":true,"input":[]}`,
		`{ "spaces": 1 }`,
		`not json`,
		`{"n":1.0}`,
	} {
		id := fmt.Sprint(i)
		turn := js.AsObject(r.request(id, []byte(body)).Get("turn"))
		keep(js.AsObject(turn.Get("pool")))
		if got := bodyOf(t, pool, js.Stringify(js.AsObject(turn.Get("requests")).Get(id))); got != body {
			t.Fatalf("%s became %s", body, got)
		}
	}
	for i := range 40 {
		said = append(said, js.Obj("role", "user", "content", strings.Repeat("long ", 200)+fmt.Sprint(i)))
		if i == 20 {
			// The history was changed in the middle.
			said = append([]any{}, said...)
			said[10] = js.Obj("role", "user", "content", "edited")
		}
		// The context engine had the same messages first.
		fields := r.assembly(&engine.Assembly{Input: js.Obj(), Messages: said})
		keep(js.AsObject(js.AsObject(fields.Get("contextEngine")).Get("pool")))
		body := js.Stringify(js.Obj("model", "gpt", "messages", said, "stream", true))
		turn := js.AsObject(r.request("x", body).Get("turn"))
		keep(js.AsObject(turn.Get("pool")))
		stored += len(js.Stringify(turn))
		if got := bodyOf(t, pool, js.Stringify(js.AsObject(turn.Get("requests")).Get("x"))); got != string(body) {
			t.Fatalf("request %d is another one", i)
		}
	}
	if stored > 40*400 {
		t.Fatalf("40 requests take %d bytes besides their messages", stored)
	}
}

// What is left out of a trace takes its values with it. Later parts must not
// refer to them.
func TestLaterPartsDoNotReferToWhatIsLeftOut(t *testing.T) {
	deep := any("end")
	for range 80 {
		deep = []any{deep}
	}
	question := js.Obj("role", "user", "content", "hello")
	for name, left := range map[string]*engine.Assembly{
		"output": {Input: js.Obj("systemRole", "kind"), Messages: []any{question, js.Obj("headers", js.Obj("cookie", "SECRET"))}},
		"depth":  {Input: js.Obj("systemRole", "kind", "variables", deep), Messages: []any{question}, Metadata: js.Obj("n", 1.0)},
	} {
		r := setup(t).service().Open(startOf("op"))
		r.Add(engine.Part{Assembly: left})
		r.Add(closing(0, "n", 1.0))
		r.Add(engine.Part{Step: 1, Assembly: &engine.Assembly{Input: js.Obj("systemRole", "kind"), Messages: []any{question}, Metadata: js.Obj("n", 1.0)}})
		parts := itemsOf(t, r.Pending())
		if len(parts) != 3 || strings.Contains(string(parts[0].bytes()), "kind") {
			t.Fatalf("%s: %d parts, the first is %s", name, len(parts), parts[0].bytes())
		}
		pool := map[string][]byte{}
		ce, err := js.Parse(string(parts[2].get("contextEngine")))
		if err != nil {
			t.Fatal(err)
		}
		for ref, value := range js.AsObject(js.AsObject(ce).Get("pool")).All() {
			pool[ref] = js.Stringify(value)
		}
		role := js.AsString(js.AsObject(js.AsObject(ce).Get("inputRefs")).Get("systemRole"))
		if string(pool[role]) != `"kind"` || pool[js.AsString(js.AsObject(ce).Get("outputRef"))] == nil || !js.AsObject(ce).Has("metadata") {
			t.Errorf("%s: the next step refers to values that no part has: %s", name, parts[2].get("contextEngine"))
		}
	}
}

// The turn waits until its last step is written as JSON.
func TestRecordingIsQuick(t *testing.T) {
	if testing.Short() {
		t.Skip("measures time")
	}
	f := setup(t)
	r := f.service().Open(startOf("op"))
	var said []any
	for i := range 400 {
		said = append(said, js.Obj("role", "user", "content", strings.Repeat(fmt.Sprintf("message %d ", i), 200)))
	}
	add := func(step int) time.Duration {
		began := time.Now()
		r.Add(engine.Part{Step: step, Assembly: &engine.Assembly{Input: js.Obj(), Messages: said}})
		r.Sent(step, "x", js.Stringify(js.Obj("messages", said)))
		r.Add(closing(step, "content", strings.Repeat("x", 500<<10)))
		r.Pending()
		r.Saved(true)
		return time.Since(began)
	}
	add(0)
	slowest := time.Duration(0)
	for step := 1; step < 20; step++ {
		said = append(said, js.Obj("role", "user", "content", "one more"))
		slowest = max(slowest, add(step))
	}
	t.Logf("the slowest step took %v with %d messages", slowest, len(said))
}
