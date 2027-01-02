package state

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testheap"
)

// memory is an object store that can fail.
type memory struct {
	mu      sync.Mutex
	objects map[string][]byte
	puts    int
	// fail returns the error of a request.
	fail func(op, name string) error
}

func newMemory() *memory { return &memory{objects: map[string][]byte{}} }

func (m *memory) do(op, name string, work func() error) error {
	m.mu.Lock()
	fail := m.fail
	m.mu.Unlock()
	if fail != nil {
		if err := fail(op, name); err != nil {
			return err
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return work()
}

func (m *memory) Put(_ context.Context, name string, body []byte) error {
	return m.do("put", name, func() error { m.puts++; m.objects[name] = bytes.Clone(body); return nil })
}

func (m *memory) Get(_ context.Context, name string) (body []byte, err error) {
	return body, m.do("get", name, func() error {
		var ok bool
		if body, ok = m.objects[name]; !ok {
			return fmt.Errorf("%w: no object", ErrGone)
		}
		body = bytes.Clone(body)
		return nil
	})
}

func (m *memory) Delete(_ context.Context, prefix string) error {
	return m.do("delete", prefix, func() error {
		for name := range m.objects {
			if strings.HasPrefix(name, prefix) {
				delete(m.objects, name)
			}
		}
		return nil
	})
}

func (m *memory) breaks(fail func(op, name string) error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fail = fail
}

func (m *memory) names() (all []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for name := range m.objects {
		all = append(all, name)
	}
	return all
}

var errOut = errors.New("the object store does not answer")

func out(ops string) func(op, name string) error {
	return func(op, _ string) error {
		if strings.Contains(ops, op) {
			return errOut
		}
		return nil
	}
}

// noise cannot be compressed.
func noise(size int) []byte {
	out := make([]byte, size)
	random := rand.NewChaCha8([32]byte{byte(size), byte(size >> 8), byte(size >> 16), byte(size >> 24)})
	_, _ = random.Read(out)
	return out
}

func (f *fixture) storing(name string, m *memory) *Ledger {
	return New(f.db, Config{Deployment: f.dep, Worker: name, Objects: m})
}

func (f *fixture) begin(l *Ledger, turn string, content []byte) error {
	r := request(turn, "request")
	r.Content = content
	_, err := l.Start(f.ctx, r)
	return err
}

func (f *fixture) left() []string {
	f.t.Helper()
	keys, err := f.db.Keys(f.ctx, "agent:*:"+f.dep+":*").Result()
	f.ok(err)
	return keys
}

func TestLargePartsAreTheSameAfterwards(t *testing.T) {
	text := bytes.Repeat([]byte(`{"role":"user","content":"again and again"},`), 1<<20/40)
	for _, test := range []struct {
		name    string
		content []byte
		objects int
	}{
		{"small", noise(large - 1), 0},
		{"looks packed", append([]byte{packed}, `[{"sum":"x"}]`+"\n"...), 0},
		{"compresses well", text, 0},
		{"1 MiB", noise(large), 1},
		{"35 MB", noise(35_000_000), 1},
		{"75 MB", append(noise(75_000_000), text...), 1},
		{"100 MB", noise(100_000_000), 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			f, m := setup(t), newMemory()
			f.ok(f.begin(f.storing("a", m), "t", test.content))
			if n := len(m.names()); n != test.objects {
				t.Fatalf("%d objects", n)
			}
			stored := f.db.HStrLen(f.ctx, f.worker("", "").key("t", "parts"), ContentPart).Val()
			if stored > large+4096 {
				t.Fatalf("%d bytes in Redis", stored)
			}
			c, err := f.storing("b", m).Take(f.ctx, "t")
			f.ok(err)
			if c.Size() != len(test.content)+len("request") || c.Objects != (test.objects > 0) {
				t.Fatal("the size is not known before it is read", c.Size(), c.Objects)
			}
			f.ok(c.Open(f.ctx))
			if !bytes.Equal(c.Parts[ContentPart], test.content) {
				t.Fatal("changed on the way")
			}
			// The same for what a running turn saves and a signal brings.
			f.ok(c.Save(f.ctx, Change{Set: map[string][]byte{"state": test.content}}))
			f.signal(f.storing("host", m), Signal{Turn: "t", ID: "d", Kind: Decision, Subject: "a", Body: test.content}, Accepted, "")
			f.lose(c.l, "t")
			c = f.claimed(f.storing("c", m))
			got, err := c.Signals(f.ctx)
			f.ok(err)
			if !bytes.Equal(c.Parts["state"], test.content) || len(got) != 1 || !bytes.Equal(got[0].Body, test.content) {
				t.Fatal("changed on the way")
			}
		})
	}
}

// The files of an agent come with the start and with every decision.
func TestTheTextOfFilesIsStoredOnce(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	files := fmt.Sprintf(`"fileContents":[{"content":"%x \" ] }"}]`, noise(3<<20))
	first, second := `{"a":1,"knowledge":{`+files+`},"b":[]}`, `{"decided":true,"knowledge":{`+files+`}}`
	f.ok(f.begin(l, "t", []byte(first)))
	if m.puts != 1 {
		t.Fatal(m.puts, "objects")
	}
	c := f.claimed(l)
	name := m.names()[0]
	f.signal(l, Signal{Turn: "t", ID: "d", Kind: Decision, Subject: "a", Body: []byte(second)}, Accepted, "")
	if names := m.names(); len(names) != 1 || names[0] != name {
		t.Fatal("stored twice", names)
	}
	got, err := c.Signals(f.ctx)
	f.ok(err)
	if string(c.Parts[ContentPart]) != first || string(got[0].Body) != second {
		t.Fatal("changed on the way")
	}
	// Files that changed meanwhile are other files.
	f.signal(l, Signal{Turn: "t", ID: "e", Kind: Decision, Subject: "b", Body: []byte(strings.Replace(second, ` \" ] }`, " changed", 1))}, Accepted, "")
	if len(m.names()) != 2 {
		t.Fatal("the new text is not stored")
	}
}

func TestAStartThatCannotStoreItsContentIsTriedAgain(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	m.breaks(out("put"))
	if err := f.begin(l, "t", noise(2<<20)); !errors.Is(err, errOut) {
		t.Fatal(err)
	}
	if c := f.next(l); c != nil {
		t.Fatal("a turn without its content runs")
	}
	m.breaks(nil)
	f.ok(f.begin(l, "t", noise(2<<20)))
	if c := f.claimed(l); !bytes.Equal(c.Parts[ContentPart], noise(2<<20)) {
		t.Fatal("other content")
	}
	// One that nobody tries again goes from the list after a while.
	m.breaks(out("put"))
	if f.begin(l, "u", noise(2<<20)) == nil {
		t.Fatal("started")
	}
	check := func() bool {
		_, _, err := l.Check(f.ctx, 0, 100)
		f.ok(err)
		return f.db.HExists(f.ctx, l.turns(), "u").Val()
	}
	if !check() {
		t.Fatal("removed while it may still start")
	}
	f.ok(f.db.HSet(f.ctx, l.turns(), "u", "1:abc:group").Err())
	if check() {
		t.Fatal("stays for ever")
	}
	if !f.db.HExists(f.ctx, l.turns(), "t").Val() {
		t.Fatal("the other one went as well")
	}
}

// An answer cannot be had again, so it stays in Redis then.
func TestARunningTurnDoesNotNeedTheObjectStore(t *testing.T) {
	f, m := setup(t), newMemory()
	f.start(f.storing("host", m), "t")
	c := f.claimed(f.storing("a", m))
	tries := 0
	m.breaks(func(op, _ string) error {
		if op == "put" {
			tries++
		}
		return errOut
	})
	f.ok(c.Save(f.ctx, Change{Set: map[string][]byte{"state": noise(2 << 20)}}))
	if tries != putTries || len(m.names()) != 0 {
		t.Fatal(tries, "tries")
	}
	f.lose(c.l, "t")
	if c = f.claimed(f.storing("b", m)); !bytes.Equal(c.Parts["state"], noise(2<<20)) || c.Objects {
		t.Fatal("changed on the way")
	}
}

func TestWhatCannotBeReadNowIsReadLater(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	f.ok(f.begin(l, "t", noise(2<<20)))
	m.breaks(out("get"))
	for times := 1; times <= 12; times++ {
		c, err := l.Take(f.ctx, "t")
		f.ok(err)
		if c == nil || c.Crashes != 0 {
			t.Fatal("not a crash", c)
		}
		if err = c.Open(f.ctx); !errors.Is(err, errOut) || errors.Is(err, ErrGone) {
			t.Fatal(err)
		}
		n, err := c.Unread(f.ctx)
		f.ok(err)
		at, _ := f.db.HGet(f.ctx, l.key("t", "head"), "at:due").Float64()
		wait := time.Until(time.UnixMilli(int64(at)))
		if want := min(time.Minute, time.Second<<min(times-1, 10)); n != times || wait < want-time.Second || wait > want+time.Second {
			t.Fatalf("time %d: %d in a row, next in %v", times, n, wait)
		}
		if again, err := l.Take(f.ctx, "t"); err != nil || again != nil {
			t.Fatal("no pause", again, err)
		}
		f.dueAt(l, "due", "t", 1)
	}
	m.breaks(nil)
	c := f.claimed(l)
	if !bytes.Equal(c.Parts[ContentPart], noise(2<<20)) {
		t.Fatal("changed on the way")
	}
	f.ok(c.Save(f.ctx, Change{Progress: true}))
	if f.db.HGet(f.ctx, l.key("t", "head"), "unread").Val() != "0" {
		t.Fatal("still counted")
	}
}

// A user who stops a turn does not wait until its state can be read.
func TestAStopDoesNotWaitForTheObjectStore(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	f.ok(f.begin(l, "t", noise(2<<20)))
	f.signal(l, Signal{Turn: "t", ID: "d", Kind: Decision, Subject: "a", Body: noise(3 << 20)}, Accepted, "")
	m.breaks(out("get delete"))
	c, err := l.Take(f.ctx, "t")
	f.ok(err)
	_, err = c.Unread(f.ctx)
	f.ok(err)
	f.signal(f.worker("host", ""), Signal{Turn: "t", ID: "s", Kind: Stop, Body: []byte("stop")}, Accepted, "")
	// It is due at once, for a process that knows no object store as well.
	if c, err = f.worker("watchdog", "").Take(f.ctx, "t"); err != nil || c == nil || !c.Stopping || !c.Objects {
		t.Fatal("not due", c, err)
	}
	f.ok(c.OpenHere(f.ctx))
	if !c.Skipped[ContentPart] || string(c.Parts[StartPart]) != "request" {
		t.Fatal(c.Skipped)
	}
	got, err := c.Signals(f.ctx)
	f.ok(err)
	if len(got) != 2 || got[0].Body != nil || string(got[1].Body) != "stop" {
		t.Fatal(got)
	}
	f.ok(c.Forget(f.ctx))
	f.ok(c.Seal(f.ctx, Change{}))
	f.ok(c.Finish(f.ctx, []byte("end")))
}

func TestWhatIsGoneIsNotAwaited(t *testing.T) {
	for name, damage := range map[string]func(m *memory, name string){
		"missing": func(m *memory, name string) { delete(m.objects, name) },
		"another": func(m *memory, name string) { m.objects[name] = packer.EncodeAll(noise(2<<20+1), nil) },
		"cut off": func(m *memory, name string) { m.objects[name] = m.objects[name][:1000] },
		"changed": func(m *memory, name string) { m.objects[name][5000] ^= 1 },
	} {
		t.Run(name, func(t *testing.T) {
			f, m := setup(t), newMemory()
			l := f.storing("a", m)
			f.ok(f.begin(l, "t", noise(2<<20)))
			damage(m, m.names()[0])
			c, err := l.Take(f.ctx, "t")
			f.ok(err)
			if err = c.Open(f.ctx); !errors.Is(err, ErrGone) {
				t.Fatal(err)
			}
		})
	}
}

// A message that nobody took in goes back to the user when the turn ends, and a
// user who stops it does not wait for the object store.
func TestAWaitingMessageDoesNotNeedTheObjectStore(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	f.start(l, "t")
	c := f.claimed(l)
	said := noise(3 << 20)
	f.signal(l, Signal{Turn: c.Turn, ID: "m", Kind: Steer, Subject: "m", Body: said}, Accepted, "")
	m.breaks(out("put get delete"))
	left, err := c.Steers(f.ctx)
	f.ok(err)
	if len(left) != 1 || !bytes.Equal(left[0].Body, said) || len(m.names()) != 0 {
		t.Fatal(len(left), "messages", m.names())
	}
}

func TestTheObjectsOfATurnGoWithIt(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	finish := func(turn string) *Event {
		t.Helper()
		f.ok(f.begin(l, turn, noise(2<<20)))
		c, err := l.Take(f.ctx, turn)
		f.ok(err)
		f.ok(c.Seal(f.ctx, Change{}))
		f.ok(c.Finish(f.ctx, []byte("end")))
		e, err := l.NextEvent(f.ctx, time.Minute)
		f.ok(err)
		return e
	}
	f.ok(f.begin(l, "tt", noise(2<<20))) // Another turn, whose ID begins like the first.
	e := finish("t")
	if len(m.names()) != 2 {
		t.Fatal("deleted before the end is confirmed")
	}
	f.ok(e.Confirm(f.ctx))
	l.Cleared()
	if names := m.names(); len(names) != 1 || !strings.Contains(names[0], "/tt/") {
		t.Fatal(names)
	}
	if entries := f.db.HKeys(f.ctx, l.turns()).Val(); len(entries) != 1 || entries[0] != "tt" {
		t.Fatal(entries)
	}
	f.ok(l.Drop(f.ctx, "tt"))
	if left := f.left(); len(left) != 0 || len(m.names()) != 0 {
		t.Fatal(left, m.names())
	}

	// Without the store the state stays for a few more tries, and then the bucket
	// has to remove the objects.
	e = finish("t")
	m.breaks(out("delete"))
	f.ok(e.Confirm(f.ctx))
	l.Cleared()
	for n := 1; ; n++ {
		at, _ := f.db.HGet(f.ctx, l.key("t", "head"), "at:outbox").Float64()
		if at == 0 {
			if n != 5 {
				t.Fatal("given up after", n)
			}
			break
		}
		if wait := time.Until(time.UnixMilli(int64(at))); wait < clearAgain-5*time.Second {
			t.Fatal("no pause", wait)
		}
		f.dueAt(l, "outbox", "t", 1)
		if e, err := l.NextEvent(f.ctx, time.Minute); e != nil || err != nil {
			t.Fatal(e, err)
		}
		l.Cleared()
	}
	if left := f.left(); len(left) != 0 {
		t.Fatal(left)
	}
}

// Whoever controls the client of a tool can send its result again and again.
func TestARefusedSignalUploadsNothing(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	f.start(l, "t")
	result := Signal{Turn: "t", ID: "r", Kind: Result, Subject: "a", Body: []byte("small")}
	f.signal(l, result, Accepted, "")
	for range 3 {
		result.Body = noise(large + 1)
		f.signal(l, result, Conflict, "signal")
		other := result
		other.ID = "s"
		f.signal(l, other, Conflict, "result:a")
	}
	// The first other one is kept, to tell what was in dispute.
	if m.puts > 1 {
		t.Fatal(m.puts, "uploads")
	}
	f.finish(l, "t", m)
}

// Another result can be faster than the upload.
func TestAnUploadThatCameTooLateGoesWithTheTurn(t *testing.T) {
	f, m := setup(t), newMemory()
	l := f.storing("a", m)
	f.start(l, "t")
	first := sync.OnceFunc(func() {
		f.signal(l, Signal{Turn: "t", ID: "r", Kind: Result, Subject: "a", Body: []byte("small")}, Accepted, "")
	})
	m.fail = func(op, _ string) error {
		if op == "put" {
			first()
		}
		return nil
	}
	f.signal(l, Signal{Turn: "t", ID: "r", Kind: Result, Subject: "a", Body: noise(large + 1)}, Conflict, "signal")
	if len(m.names()) != 1 {
		t.Fatal("nothing was uploaded")
	}
	f.finish(l, "t", m)
}

// The turn can even be gone before the upload is there.
func TestAnUploadAfterTheTurnIsGoneLeavesNothing(t *testing.T) {
	for _, kind := range []string{"signal", "save"} {
		t.Run(kind, func(t *testing.T) {
			f, m := setup(t), newMemory()
			l, other := f.storing("a", m), f.storing("b", m)
			f.start(l, "t")
			var c *Claim
			if kind == "save" {
				c = f.claimed(l)
			}
			end := sync.OnceFunc(func() {
				if c != nil {
					f.lose(l, "t")
				}
				f.finish(other, "t", m)
			})
			m.breaks(func(op, _ string) error {
				if op == "put" {
					end()
				}
				return nil
			})
			if c == nil {
				f.signal(l, Signal{Turn: "t", ID: "r", Kind: Result, Subject: "a", Body: noise(large + 1)}, Missing, "")
			} else if err := c.Save(f.ctx, Change{Set: map[string][]byte{"state": noise(large + 1)}}); !errors.Is(err, ErrLost) {
				t.Fatal(err)
			}
			if m.puts != 1 || len(m.names()) != 0 {
				t.Fatal(m.puts, "uploads,", m.names(), "stay")
			}
		})
	}
}

// finish ends a turn whose objects have to go then.
func (f *fixture) finish(l *Ledger, turn string, m *memory) {
	f.t.Helper()
	c, err := l.Take(f.ctx, turn)
	f.ok(err)
	_, err = c.Signals(f.ctx)
	f.ok(err)
	f.ok(c.Seal(f.ctx, Change{}))
	f.ok(c.Finish(f.ctx, []byte("end")))
	_, err = f.confirm(l)
	f.ok(err)
	l.Cleared()
	if left := m.names(); len(left) != 0 {
		f.t.Fatalf("%q stay", left)
	}
}

// stuck is a store that takes a request and never answers.
type stuck struct {
	*memory
	asked chan struct{}
}

func (s stuck) Put(ctx context.Context, _ string, _ []byte) error {
	select {
	case s.asked <- struct{}{}:
	default:
	}
	<-ctx.Done()
	return ctx.Err()
}

func TestAStopDoesNotWaitForAnUpload(t *testing.T) {
	f, s := setup(t), stuck{newMemory(), make(chan struct{}, 1)}
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Objects: s})
	f.start(l, "t")
	c := f.claimed(l)
	state := noise(large + 1)
	saved := make(chan error, 1)
	go func() { saved <- c.Save(f.ctx, Change{Set: map[string][]byte{"state": state}}) }()
	<-s.asked
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Stop, Body: []byte("stop")}, Accepted, "")
	select {
	case err := <-saved:
		f.ok(err)
	case <-time.After(2 * time.Second):
		t.Fatal("it still waits")
	}
	// Nor does what the turn saves once it knows.
	_, err := c.Signals(f.ctx)
	f.ok(err)
	began := time.Now()
	f.ok(c.Save(f.ctx, Change{Set: map[string][]byte{"end": noise(large + 1)}}))
	if took := time.Since(began); took > time.Second {
		t.Fatal("the end took", took)
	}
	f.lose(l, "t")
	if c = f.claimed(l); !bytes.Equal(c.Parts["state"], state) {
		t.Fatal("changed on the way")
	}
}

// silent is an object store that takes what it gets and never returns it.
type silent struct {
	*memory
	asked chan struct{}
}

func (s silent) Get(ctx context.Context, name string) ([]byte, error) {
	return nil, stuck{s.memory, s.asked}.Put(ctx, name, nil)
}

func TestAStopDoesNotWaitForAMessageThatIsBeingRead(t *testing.T) {
	f, s := setup(t), silent{newMemory(), make(chan struct{}, 1)}
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Objects: s})
	f.start(l, "t")
	c := f.claimed(l)
	f.signal(l, Signal{Turn: "t", ID: "d", Kind: Decision, Subject: "a", Body: noise(large + 1)}, Accepted, "")
	type answer struct {
		got []Received
		err error
	}
	heard := make(chan answer, 1)
	go func() {
		got, err := c.Signals(f.ctx)
		heard <- answer{got, err}
	}()
	<-s.asked
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Stop, Body: []byte("stop")}, Accepted, "")
	select {
	case it := <-heard:
		f.ok(it.err)
		if len(it.got) != 2 || it.got[0].Body != nil || string(it.got[1].Body) != "stop" {
			t.Fatal(it.got)
		}
	case <-time.After(2*redisdb.Timeout + 2*time.Second):
		t.Fatal("it still waits")
	}
}

// Waiting messages stay in Redis, and a worker reads all of them at once. So there
// is an end to what they take, however small they get.
func TestWaitingMessagesTakeLimitedRoom(t *testing.T) {
	for name, body := range map[string][]byte{"dense": noise(SteerRoom / 3), "one letter": bytes.Repeat([]byte("a"), SteerRoom/3)} {
		t.Run(name, func(t *testing.T) {
			f := setup(t)
			l := f.worker("w", "")
			f.start(l, "t")
			send := func(id string, want Status) {
				t.Helper()
				f.signal(l, Signal{Turn: "t", ID: id, Kind: Steer, Subject: id, Body: append([]byte(id), body...)}, want, "")
			}
			send("a", Accepted)
			send("b", Accepted)
			send("c", Full)
			f.signal(l, Signal{Turn: "t", ID: "small", Kind: Steer, Subject: "small", Body: []byte("hi")}, Accepted, "")
			f.signal(l, Signal{Turn: "t", ID: "w", Kind: Withdraw, Subject: "a"}, Accepted, "")
			send("d", Accepted)
			send("e", Full)
			c := f.claimed(l)
			_, err := c.Signals(f.ctx)
			f.ok(err)
			f.ok(c.Save(f.ctx, Change{Adopt: []string{"b"}}))
			send("f", Accepted)
		})
	}
}

// Decoders wait for their next use for as long as the process lives. They must not
// keep the values they read in memory until then.
func TestADecoderKeepsNothing(t *testing.T) {
	random := make([]byte, 300<<10)
	_, _ = rand.NewChaCha8([32]byte{}).Read(random)
	for name, plain := range map[string][]byte{"text": bytes.Repeat([]byte("a large conversation "), 50_000), "what does not compress": random} {
		t.Run(name, func(t *testing.T) {
			body := packer.EncodeAll(plain, nil)
			raw, err := unpacker.DecodeAll(body, nil)
			if err != nil || !bytes.Equal(raw, plain) {
				t.Fatalf("read %d of %d bytes: %v", len(raw), len(plain), err)
			}
			if testheap.Bytes(raw)(unpacker) {
				t.Error("what was read is still in memory")
			}
			if testheap.Bytes(body)(unpacker) {
				t.Error("what it was read from is still in memory")
			}
		})
	}
}
