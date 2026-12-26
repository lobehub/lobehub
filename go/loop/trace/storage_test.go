package trace

import (
	"bytes"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/loop/trace/s3test"
)

func TestTheEnvironmentNamesBothBucketsOrNone(t *testing.T) {
	full := map[string]string{}
	for prefix, name := range map[string]string{"LOOP_TRACE_S3_": "recordings", "LOOP_TRACE_R2_": "files"} {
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
	recordings, snapshots, err := FromEnv(with("LOOP_TRACE_S3_ENABLE_PATH_STYLE", "1"))
	if err != nil || recordings.Name != "recordings" || !recordings.PathStyle || snapshots.Name != "files" || snapshots.PathStyle {
		t.Fatalf("%+v %+v %v", recordings, snapshots, err)
	}
	if recordings, snapshots, err = FromEnv(func(string) string { return "" }); recordings != nil || snapshots != nil || err != nil {
		t.Fatalf("without variables: %v %v %v", recordings, snapshots, err)
	}
	var onlyOne []string
	for name := range full {
		if strings.HasPrefix(name, "LOOP_TRACE_R2_") {
			onlyOne = append(onlyOne, name, "")
		}
	}
	for name, env := range map[string]func(string) string{
		"one of two buckets": with(onlyOne...),
		"no key":             with("LOOP_TRACE_R2_ACCESS_KEY_ID", ""),
		"plain http":         with("LOOP_TRACE_S3_ENDPOINT", "http://store.example"),
		"a path":             with("LOOP_TRACE_S3_ENDPOINT", "https://store.example/files"),
		"no boolean":         with("LOOP_TRACE_S3_ENABLE_PATH_STYLE", "maybe"),
		"the same bucket":    with("LOOP_TRACE_S3_BUCKET", "files", "LOOP_TRACE_S3_ENDPOINT", "https://STORE.example/"),
	} {
		if _, _, err := FromEnv(env); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, _, err = FromEnv(with("LOOP_TRACE_R2_ENDPOINT", "http://secret-host.example")); err == nil || strings.Contains(err.Error(), "secret-host") {
		t.Fatalf("the error shows the value: %v", err)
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
