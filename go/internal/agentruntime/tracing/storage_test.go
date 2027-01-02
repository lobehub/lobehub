package tracing

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"

	"github.com/lobehub/lobehub/go/internal/agentruntime/tracing/s3test"
)

// Without a bucket for recordings nothing is recorded, whatever LobeHub's own
// bucket looks like. With one, the other has to be complete.
func TestTheEnvironmentNamesTheBuckets(t *testing.T) {
	full := map[string]string{}
	for prefix, name := range map[string]string{"AGENT_RUNTIME_S3_": "recordings", "S3_": "files"} {
		maps.Copy(full, map[string]string{prefix + "ENDPOINT": "https://store.example", prefix + "REGION": "auto", prefix + "BUCKET": name,
			prefix + "ACCESS_KEY_ID": "id", prefix + "SECRET_ACCESS_KEY": "secret"})
	}
	with := func(changes ...string) func(string) string {
		env := maps.Clone(full)
		for i := 0; i < len(changes); i += 2 {
			env[changes[i]] = changes[i+1]
		}
		return func(name string) string { return env[name] }
	}
	recordings, snapshots, err := FromEnv(with("AGENT_RUNTIME_S3_ENABLE_PATH_STYLE", "1"))
	if err != nil || recordings.Name != "recordings" || !recordings.PathStyle || snapshots.Name != "files" || snapshots.PathStyle {
		t.Fatalf("%+v %+v %v", recordings, snapshots, err)
	}

	var ours, theirs []string
	for name := range full {
		if strings.HasPrefix(name, "S3_") {
			theirs = append(theirs, name, "")
		} else {
			ours = append(ours, name, "")
		}
	}
	for name, env := range map[string]func(string) string{
		"without variables": func(string) string { return "" },
		"only LobeHub's":    with(ours...),
		"an incomplete one": with(append(ours, "S3_BUCKET", "")...),
		"one Go refuses":    with(append(ours, "S3_ENDPOINT", "nowhere")...),
		"the style alone":   with(append(ours, "AGENT_RUNTIME_S3_ENABLE_PATH_STYLE", "0")...),
	} {
		if recordings, snapshots, err := FromEnv(env); recordings != nil || snapshots != nil || err != nil {
			t.Errorf("%s: %v %v %v", name, recordings, snapshots, err)
		}
	}

	for name, test := range map[string]struct {
		env  func(string) string
		want string
	}{
		"none of LobeHub's": {with(theirs...), "S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY"},
		"no key":            {with("S3_ACCESS_KEY_ID", ""), "missing: S3_ACCESS_KEY_ID"},
		"parts of both":     {with("AGENT_RUNTIME_S3_REGION", "", "S3_BUCKET", ""), "missing: AGENT_RUNTIME_S3_REGION, S3_BUCKET"},
		"plain http":        {with("AGENT_RUNTIME_S3_ENDPOINT", "http://store.example"), "invalid AGENT_RUNTIME_S3_*"},
		"a path":            {with("AGENT_RUNTIME_S3_ENDPOINT", "https://store.example/files"), "invalid AGENT_RUNTIME_S3_*"},
		"no address":        {with("S3_ENDPOINT", "hidden-store"), "invalid S3_*"},
		"no boolean":        {with("AGENT_RUNTIME_S3_ENABLE_PATH_STYLE", "maybe"), "ENABLE_PATH_STYLE"},
		"the same bucket":   {with("AGENT_RUNTIME_S3_BUCKET", "files", "AGENT_RUNTIME_S3_ENDPOINT", "https://STORE.example/"), "different buckets"},
		"with its port":     {with("AGENT_RUNTIME_S3_BUCKET", "files", "AGENT_RUNTIME_S3_ENDPOINT", "https://store.example:443"), "different buckets"},
		"from the inside":   {with("AGENT_RUNTIME_S3_BUCKET", "files", "AGENT_RUNTIME_S3_ENDPOINT", "http://localhost:9000", "S3_INTERNAL_ENDPOINT", "http://localhost:9000"), "different buckets"},
		"from the outside":  {with("AGENT_RUNTIME_S3_BUCKET", "files", "S3_INTERNAL_ENDPOINT", "http://store:9000"), "different buckets"},
		"twice in AWS": {with("AGENT_RUNTIME_S3_BUCKET", "files", "AGENT_RUNTIME_S3_ENDPOINT", "https://s3.us-east-2.amazonaws.com",
			"S3_ENDPOINT", "https://s3.amazonaws.com"), "different buckets"},
	} {
		if _, _, err := FromEnv(test.env); err == nil || !strings.Contains(err.Error(), test.want) || strings.Contains(err.Error(), "store") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// The worker reads the variables of LobeHub's bucket as LobeHub Server does, see
// packages/env/src/file.ts and modules/S3.
func TestLobeHubsBucketAsTheServerReadsIt(t *testing.T) {
	read := func(more map[string]string) *Bucket {
		t.Helper()
		env := map[string]string{
			"AGENT_RUNTIME_S3_ENDPOINT": "https://recordings.example", "AGENT_RUNTIME_S3_REGION": "us-east-2", "AGENT_RUNTIME_S3_BUCKET": "recordings",
			"AGENT_RUNTIME_S3_ACCESS_KEY_ID": "id", "AGENT_RUNTIME_S3_SECRET_ACCESS_KEY": "secret",
			"S3_ENDPOINT": "https://files.example", "S3_BUCKET": "files", "S3_ACCESS_KEY_ID": "file-id", "S3_SECRET_ACCESS_KEY": "file-secret",
		}
		maps.Copy(env, more)
		_, snapshots, err := FromEnv(func(name string) string { return env[name] })
		if err != nil {
			t.Fatal(err)
		}
		return snapshots
	}
	want := Bucket{Endpoint: "https://files.example", Region: "us-east-1", Name: "files", AccessKeyID: "file-id", SecretAccessKey: "file-secret"}
	if got := read(nil); *got != want {
		t.Errorf("%+v", got)
	}
	for style, on := range map[string]bool{"": false, "0": false, "1": true, "true": false} {
		if got := read(map[string]string{"S3_ENABLE_PATH_STYLE": style}); got.PathStyle != on {
			t.Errorf("path style %q: %v", style, got.PathStyle)
		}
	}
	if got := read(map[string]string{"S3_REGION": "auto", "S3_INTERNAL_ENDPOINT": "http://minio:9000"}); got.Region != "auto" || got.Endpoint != "http://minio:9000" {
		t.Errorf("%+v", got)
	}
	if got := read(map[string]string{"S3_ENDPOINT": "http://minio:9000"}); got.Endpoint != "http://minio:9000" {
		t.Errorf("%+v", got)
	}
}

func TestObjectsAreWrittenOnce(t *testing.T) {
	f := setup(t)
	objects := f.service().recordings
	key := rootOf("t") + fingerprint([]byte("a")) + ".zst"
	f.ok(objects.Put(f.ctx, key, []byte("one")))
	f.ok(objects.Put(f.ctx, key, []byte("one")))
	if err := objects.Put(f.ctx, key, []byte("two")); !errors.Is(err, errConflict) {
		t.Fatalf("replaced: %v", err)
	}
	if body, err := objects.Get(f.ctx, key); err != nil || string(body) != "one" {
		t.Fatalf("%s %v", body, err)
	}
	f.s3.Store(key, []byte("broken"))
	if _, err := objects.Get(f.ctx, key); !errors.Is(err, errCorrupt) {
		t.Fatalf("a damaged object: %v", err)
	}
	f.s3.Remove(key)
	if _, err := objects.Get(f.ctx, key); !errors.Is(err, errMissing) {
		t.Fatalf("a deleted object: %v", err)
	}

	// A store that does not know the checksum is read back instead.
	for message, want := range map[string]error{"x-amz-checksum-sha256 is not implemented": nil, "something else": errUnavailable} {
		refused := 0
		f.s3.Remove(key)
		f.s3.Break(func(r s3test.Request) *s3test.Fault {
			if r.Op == "Put" && refused == 0 {
				refused++
				return &s3test.Fault{Status: 501, Code: "NotImplemented", Message: message}
			}
			return nil
		})
		if err := objects.Put(f.ctx, key, []byte("one")); !errors.Is(err, want) || (f.s3.Body(key) != nil) != (want == nil) {
			t.Fatalf("%s: %v", message, err)
		}
	}
	f.s3.Break(nil)
	for _, wrong := range []string{"files/a.png", pathOf("t"), rootOf("t") + "../a", rootOf("t") + "x.zst", latestName} {
		if err := objects.Put(f.ctx, wrong, nil); !errors.Is(err, errInvalid) {
			t.Errorf("%s: %v", wrong, err)
		}
	}
}

// The name of an object is that of its content before it was compressed. Two versions
// of this program can compress the same content to different bytes, and both can write
// it: one goes on with what the other began.
func TestAnotherVersionWroteTheSameObject(t *testing.T) {
	f := setup(t)
	recordings := f.service().recordings
	plain := bytes.Repeat([]byte(`{"role":"user","content":"a step of a turn"}`), 5000)
	other, err := zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedBestCompression))
	f.ok(err)
	theirs, ours := other.EncodeAll(plain, nil), compress(plain)
	if bytes.Equal(theirs, ours) {
		t.Fatal("both versions wrote the same bytes")
	}
	for name, put := range map[string]func(context.Context, string, []byte) error{"a recording": recordings.Put, "a part of a turn": contents{recordings}.Put} {
		key := rootOf(name[:3]) + fingerprint(plain) + ".zst"
		f.ok(put(f.ctx, key, theirs))
		if err := put(f.ctx, key, ours); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if body := f.s3.Body(key); !bytes.Equal(body, theirs) {
			t.Errorf("%s was replaced", name)
		}
		if err := put(f.ctx, key, compress(plain[1:])); !errors.Is(err, errConflict) {
			t.Errorf("%s with other content: %v", name, err)
		}
	}
}

// A worker of another version died after it had stored the parts of a turn and before
// latest.json named them. The next one writes the same parts, and the trace is whole.
func TestAnotherVersionBeganATrace(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	p.use("found")
	p.ask("two")
	f.s3.Break(func(r s3test.Request) *s3test.Fault {
		if r.Op == "Put" && strings.HasSuffix(r.Key, latestName) {
			return &s3test.Fault{Status: 503, Code: "SlowDown"}
		}
		return nil
	})
	f.now(p.id, "upload")
	if err := s.ship(f.ctx, p.id); err == nil {
		t.Fatal("latest.json was written")
	}
	f.s3.Break(nil)
	other, err := zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedBestCompression))
	f.ok(err)
	theirs := map[string][]byte{}
	for _, key := range f.s3.Keys("") {
		plain, err := decompress(f.s3.Body(key))
		f.ok(err)
		theirs[key] = other.EncodeAll(plain, nil)
		if bytes.Equal(theirs[key], f.s3.Body(key)) {
			t.Fatal("both versions wrote the same bytes")
		}
		f.s3.Remove(key)
		f.ok(s.recordings.Put(f.ctx, key, theirs[key]))
	}
	p.finish()
	f.store(s, p.id)
	again := 0
	for key, body := range theirs {
		if bytes.Equal(f.s3.Body(key), body) && f.s3.Count("Put", key) == 3 {
			again++
		}
	}
	if again == 0 {
		t.Fatal("nothing was written a second time")
	}
	got := f.snapshot(p.id)
	if got.Total != 4 || len(got.Steps) != 4 || got.Turn["state"] != "ready" || got.Turn["missingSteps"] != nil {
		t.Fatalf("snapshot: %+v", got)
	}
	if got := got.messages(t, 2); got != "system:<Be> kind & brief|user:one|assistant:answer one|tool:found|user:two|" {
		t.Fatalf("messages: %s", got)
	}
}

func TestARecordingIsDeletedAsAWhole(t *testing.T) {
	f := setup(t)
	objects := f.service().recordings
	f.ok(objects.PutLatest(f.ctx, rootOf("t"), []byte("{}"), ""))
	for i := range 1005 {
		f.s3.Store(rootOf("t")+fingerprint(fmt.Append(nil, i))+".zst", nil)
	}
	f.s3.Store(rootOf("t")+"snapshot-3.json.zst", nil)
	f.s3.Store(rootOf("other")+latestName, nil)
	var first string
	f.s3.Break(func(r s3test.Request) *s3test.Fault {
		if first == "" {
			first = r.Op + " " + r.Key
		}
		return nil
	})
	f.ok(objects.Delete(f.ctx, rootOf("t")))
	if keys := f.s3.Keys(""); len(keys) != 1 || keys[0] != rootOf("other")+latestName {
		t.Fatalf("%d left", len(keys))
	}
	if first != "Delete "+rootOf("t")+latestName {
		t.Fatalf("began with %s", first)
	}
	f.s3.Store(rootOf("t")+"holiday.png", nil)
	if err := objects.Delete(f.ctx, rootOf("t")); err == nil || f.s3.Body(rootOf("t")+"holiday.png") == nil && len(f.s3.Keys(rootOf("t"))) == 0 {
		t.Fatalf("deleted what is not ours: %v", err)
	}
}

func large(t *testing.T, size int) []byte {
	t.Helper()
	body := make([]byte, size)
	if _, err := rand.Read(body); err != nil {
		t.Fatal(err)
	}
	return body
}

func TestSnapshotsFollowTheRulesOfR2(t *testing.T) {
	for name, size := range map[string]int{"empty": 0, "small": 1000, "one part": partSize, "a little more": partSize + 1, "three parts": 2*partSize + 5000} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := setup(t)
			files, body, path := f.service().snapshots, large(t, size), pathOf("t")
			write := func(body []byte) error {
				u, err := files.Create(f.ctx, path)
				f.ok(err)
				defer u.Abort()
				// The parts are equal whatever the size of what comes in.
				_, err = io.CopyBuffer(struct{ io.Writer }{u}, struct{ io.Reader }{bytes.NewReader(body)}, make([]byte, 100_003))
				f.ok(err)
				return u.Commit()
			}
			f.ok(write(body))
			if !bytes.Equal(f.r2.Body(path), body) {
				t.Fatal("another content")
			}
			// Once more, over what is there.
			other := large(t, size+1)
			f.ok(write(other))

			// The answer is lost, the file is there.
			f.r2.Break(func(r s3test.Request) *s3test.Fault {
				if r.Op == "Put" || r.Op == "Complete" {
					return &s3test.Fault{Lose: true}
				}
				return nil
			})
			f.ok(write(body))
			if !bytes.Equal(f.r2.Body(path), body) {
				t.Fatal("the lost answer was no success")
			}

			// Too many writes at once.
			f.r2.Break(func(r s3test.Request) *s3test.Fault {
				if r.Op == "Put" || r.Op == "Complete" {
					return &s3test.Fault{Status: 429, Code: "TooManyRequests"}
				}
				return nil
			})
			if err := write(other); !errors.Is(err, errUnavailable) || !bytes.Equal(f.r2.Body(path), body) {
				t.Fatalf("throttled: %v", err)
			}
			f.r2.Break(nil)

			// Somebody else was faster.
			for _, before := range []bool{true, false} {
				if !before {
					f.r2.Remove(path)
				}
				u, err := files.Create(f.ctx, path)
				f.ok(err)
				_, err = u.Write(other)
				f.ok(err)
				f.r2.Store(path, []byte("newer"))
				if err = u.Commit(); !errors.Is(err, errReplaced) || string(f.r2.Body(path)) != "newer" {
					t.Fatalf("a late write: %v", err)
				}
				u.Abort()
			}
			if f.r2.Uploads() != 0 {
				t.Fatal("parts stay behind")
			}
		})
	}
}

func TestAPartIsSentAgain(t *testing.T) {
	f := setup(t)
	files, body := f.service().snapshots, large(t, partSize*2)
	failures := 0
	f.r2.Break(func(r s3test.Request) *s3test.Fault {
		if r.Op == "UploadPart" && r.Part == 1 && failures < 2 {
			failures++
			return &s3test.Fault{Status: 429, Code: "TooManyRequests"}
		}
		return nil
	})
	u, err := files.Create(f.ctx, pathOf("t"))
	f.ok(err)
	_, err = u.Write(body)
	f.ok(err)
	f.ok(u.Commit())
	if failures != 2 || !bytes.Equal(f.r2.Body(pathOf("t")), body) {
		t.Fatal("not sent again")
	}
}

func TestSnapshotsHaveOnePlace(t *testing.T) {
	f := setup(t)
	files := f.service().snapshots
	for _, path := range []string{"files/a.png", "agent-traces/v1/a/b.json.zst", "agent-traces/_partial/a/b.json.zst", "agent-traces/a/../b.json.zst", "agent-traces/a/b/c.json", "/agent-traces/a/b/c.json.zst"} {
		if _, err := files.Create(f.ctx, path); !errors.Is(err, errInvalid) {
			t.Errorf("%s: %v", path, err)
		}
		if _, _, err := files.Open(f.ctx, path); !errors.Is(err, errInvalid) {
			t.Errorf("%s: %v", path, err)
		}
	}
	if snapshotPath("", "", "op") != "agent-traces/unknown/unknown/op.json.zst" {
		t.Fatal("the previous engine wrote unknown")
	}
}

func TestLatestNeverGoesBack(t *testing.T) {
	f := setup(t)
	objects, root := f.service().recordings, rootOf("t")
	ref := strings.Repeat("a", 64)
	at := func(revision uint64) *publication {
		return &publication{Root: root, Ref: ref, Revision: revision, State: "recording"}
	}
	f.ok(announce(f.ctx, objects, at(2)))
	f.ok(announce(f.ctx, objects, at(1)))
	if l := f.latest("t"); l.Revision != 2 {
		t.Fatalf("revision %d", l.Revision)
	}
	// What others added in the meantime stays.
	raced := false
	f.s3.Break(func(r s3test.Request) *s3test.Fault {
		if r.Op == "Put" && !raced {
			raced = true
			f.s3.Store(root+latestName, []byte(`{"format":1,"revision":2,"stage":{"key":"k","revision":2},"snapshot":{"key":"s","revision":1}}`))
		}
		return nil
	})
	f.ok(announce(f.ctx, objects, at(3)))
	if l := f.latest("t"); l.Revision != 3 || l.Stage == nil || l.Snapshot == nil {
		t.Fatalf("%+v", l)
	}
	if time.Since(must(time.Parse(time.RFC3339, f.latest("t").PublishedAt))) > time.Minute {
		t.Fatal("no time")
	}
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}
