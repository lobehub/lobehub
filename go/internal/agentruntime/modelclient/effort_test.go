package modelclient

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/encoding/protojson"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const (
	slowBuild = "a model request took long to build"
	sentAgain = "a vendor could not load the images of a request, it goes out again with the images inside"
)

// told is a log to read from.
type told struct {
	mu   sync.Mutex
	text strings.Builder
}

func (l *told) Write(line []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.text.Write(line)
}

// lines are those with a message.
func (l *told) lines(t *testing.T, message string) (found []map[string]any) {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	for line := range strings.Lines(l.text.String()) {
		fields := map[string]any{}
		if err := json.Unmarshal([]byte(line), &fields); err != nil {
			t.Fatal(err)
		}
		if fields["msg"] == message {
			found = append(found, fields)
		}
	}
	return found
}

// telling logs every request, however fast it was built.
func telling(u *Upstream) *told {
	log := &told{}
	u.Log, u.slow = slog.New(slog.NewJSONHandler(log, nil)), 0
	return log
}

// has compares the numbers of a line, and expects some time where a name ends in Ms.
func has(t *testing.T, line map[string]any, want map[string]float64) {
	t.Helper()
	for name, count := range want {
		if line[name] != count {
			t.Errorf("%s is %v, not %v", name, line[name], count)
		}
	}
	for _, name := range []string{"ms", "downloadMs", "checkMs", "resizeMs", "roomMs", "sharedMs"} {
		if _, is := line[name].(float64); !is {
			t.Errorf("%s is %v", name, line[name])
		}
	}
	if line["operationId"] != "op_1" || line["llmCall"] != "call_1" {
		t.Errorf("%v", line)
	}
}

func TestTheLogSaysWhatThePicturesOfARequestTook(t *testing.T) {
	small, large := drawn(t, 30, 20), drawn(t, 2400, 1200)
	u, _, _ := library(t, func(out http.ResponseWriter, r *http.Request) {
		time.Sleep(20 * time.Millisecond)
		out.Header().Set("Content-Type", "image/png")
		if r.URL.Path == "/large" {
			_, _ = out.Write(large)
		} else {
			_, _ = out.Write(small)
		}
	})
	fit := u.media.fit
	u.media.fit = func(source modelruntime.Media, edge, size int) (modelruntime.Media, int, error) {
		time.Sleep(20 * time.Millisecond)
		return fit(source, edge, size)
	}
	log := telling(u)
	inline := "data:image/png;base64," + base64.StdEncoding.EncodeToString(drawn(t, 2100, 700))
	request := u.shown("anthropic", "claude-sonnet-4-5", "image_url", "https://files/small?signature=1", "https://files/large?signature=1", inline)
	for range 2 {
		_, err := u.Call(t.Context(), request, none)
		failureOf(t, err)
	}
	lines := log.lines(t, slowBuild)
	if len(lines) != 2 {
		t.Fatalf("%v", log.text.String())
	}
	first, second := lines[0], lines[1]
	has(t, first, map[string]float64{"downloads": 2, "resizes": 2, "checks": 0, "shared": 0, "kept": 0})
	// Those of a request overlap, so that together they can take longer than it did.
	if first["downloadMs"].(float64) < 40 || first["resizeMs"].(float64) < 40 || first["ms"].(float64) < 40 {
		t.Errorf("%v", first)
	}
	if first["provider"] != "anthropic" || first["model"] != "claude-sonnet-4-5" {
		t.Errorf("%v", first)
	}
	has(t, second, map[string]float64{"downloads": 0, "resizes": 0, "checks": 0, "shared": 0, "kept": 3})
	if text := log.text.String(); strings.Contains(text, "files/") || strings.Contains(text, "signature") {
		t.Errorf("an address is in the log: %s", text)
	}
}

func TestTheLogSaysHowLongLinksWereChecked(t *testing.T) {
	u, _, _ := library(t, func(out http.ResponseWriter, _ *http.Request) {
		time.Sleep(20 * time.Millisecond)
		out.Header().Set("Content-Type", "image/png")
		out.Header().Set("Content-Length", "1000")
	})
	log := telling(u)
	_, err := u.Call(t.Context(), u.shown("google", "gemini-3-pro-preview", "image_url", "https://files/open"), none)
	failureOf(t, err)
	lines := log.lines(t, slowBuild)
	if len(lines) != 1 {
		t.Fatalf("%v", log.text.String())
	}
	has(t, lines[0], map[string]float64{"checks": 1, "downloads": 0})
	if lines[0]["checkMs"].(float64) < 20 {
		t.Errorf("%v", lines[0])
	}
}

// Somebody else loads the same picture already. That is why this one waits.
func TestTheLogSaysThatARequestWaitedForAnother(t *testing.T) {
	small, open := drawn(t, 30, 20), make(chan struct{})
	u, _, shelf := library(t, func(out http.ResponseWriter, _ *http.Request) {
		<-open
		_, _ = out.Write(small)
	})
	log := telling(u)
	key := keyOf("https://files/a", modelruntime.Need{Use: modelruntime.Picture, Limit: modelruntime.DownloadLimit})
	var all sync.WaitGroup
	all.Go(func() { pictures(t.Context(), u.media, "https://files/a") })
	waitFor(t, func() bool { shelf.mu.Lock(); defer shelf.mu.Unlock(); return len(shelf.said) == 1 })
	all.Go(func() {
		_, _ = u.Call(t.Context(), u.shown("anthropic", "claude-sonnet-4-5", "image_url", "https://files/a"), none)
	})
	waitFor(t, func() bool { return u.media.loads.waiting(key) == 2 })
	time.Sleep(20 * time.Millisecond)
	close(open)
	all.Wait()
	lines := log.lines(t, slowBuild)
	if len(lines) != 1 {
		t.Fatalf("%v", log.text.String())
	}
	has(t, lines[0], map[string]float64{"shared": 1, "downloads": 0})
	if lines[0]["sharedMs"].(float64) < 20 {
		t.Errorf("%v", lines[0])
	}
}

// A user who has waited too long stops the turn, which is when it matters most.
func TestTheLogSaysWhatAStoppedRequestWaitedFor(t *testing.T) {
	open := make(chan struct{})
	u, _, shelf := library(t, func(http.ResponseWriter, *http.Request) { <-open })
	log := telling(u)
	ctx, stop := context.WithCancel(t.Context())
	var all sync.WaitGroup
	all.Go(func() {
		_, _ = u.Call(ctx, u.shown("anthropic", "claude-sonnet-4-5", "image_url", "https://files/a"), none)
	})
	waitFor(t, func() bool { shelf.mu.Lock(); defer shelf.mu.Unlock(); return len(shelf.said) == 1 })
	stop()
	all.Wait()
	close(open)
	if lines := log.lines(t, slowBuild); len(lines) != 1 {
		t.Errorf("%v", log.text.String())
	}
}

// The download goes on for the other one, and ends after the log line of the first.
func TestTheLogSaysWhatAStoppedRequestLeavesToAnother(t *testing.T) {
	small, open := drawn(t, 30, 20), make(chan struct{})
	u, _, shelf := library(t, func(out http.ResponseWriter, _ *http.Request) {
		<-open
		_, _ = out.Write(small)
	})
	log := telling(u)
	key := keyOf("https://files/a", modelruntime.Need{Use: modelruntime.Picture, Limit: modelruntime.DownloadLimit})
	ctx, stop := context.WithCancel(t.Context())
	var first, other sync.WaitGroup
	first.Go(func() {
		_, _ = u.Call(ctx, u.shown("anthropic", "claude-sonnet-4-5", "image_url", "https://files/a"), none)
	})
	waitFor(t, func() bool { shelf.mu.Lock(); defer shelf.mu.Unlock(); return len(shelf.said) == 1 })
	other.Go(func() { pictures(t.Context(), u.media, "https://files/a") })
	waitFor(t, func() bool { return u.media.loads.waiting(key) == 2 })
	time.Sleep(20 * time.Millisecond)
	stop()
	first.Wait()
	lines := log.lines(t, slowBuild)
	close(open)
	other.Wait()
	if len(lines) != 1 {
		t.Fatalf("%v", log.text.String())
	}
	has(t, lines[0], map[string]float64{"downloads": 1, "shared": 0})
	if lines[0]["downloadMs"].(float64) < 20 {
		t.Errorf("%v", lines[0])
	}
}

func TestAFastRequestIsNotLogged(t *testing.T) {
	u, _, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { greet(out) })
	log := telling(u)
	u.slow = slowBuilding
	if _, err := u.Call(t.Context(), ask(u.route("openai", "", js.Obj("apiKey", "k"))), none); err != nil || log.text.Len() != 0 {
		t.Errorf("%v %s", err, log.text.String())
	}
}

func TestTheLogSaysThatImagesGoOutAgain(t *testing.T) {
	log := (*told)(nil)
	check := func(t *testing.T, provider string) {
		t.Helper()
		lines := log.lines(t, sentAgain)
		if len(lines) != 1 {
			t.Fatalf("%v", log.text.String())
		}
		if ms, is := lines[0]["refusedAfterMs"].(float64); !is || ms < 20 || lines[0]["operationId"] != "op_1" || lines[0]["llmCall"] != "call_1" || lines[0]["provider"] != provider {
			t.Errorf("%v", lines[0])
		}
		if strings.Contains(log.text.String(), "a.png") {
			t.Errorf("an address is in the log: %s", log.text.String())
		}
	}
	answer := func(again func(http.ResponseWriter)) http.HandlerFunc {
		return func(out http.ResponseWriter, r *http.Request) {
			if r.URL.Host == "files" {
				sendsPicture(out)
				return
			}
			if body, _ := io.ReadAll(r.Body); strings.Contains(string(body), "base64") {
				greet(out)
				return
			}
			time.Sleep(20 * time.Millisecond)
			again(out)
		}
	}
	t.Run("straight to the vendor", func(t *testing.T) {
		u, _, _ := lonely(t, nil, answer(func(out http.ResponseWriter) {
			refuse(out, 400, "Failed to download image from https://files/a.png")
		}))
		log = telling(u)
		if _, err := u.Call(t.Context(), pictured(u.route("openai", "", js.Obj("apiKey", "k"))), none); err != nil {
			t.Fatal(err)
		}
		check(t, "openai")
	})
	t.Run("through the gateway", func(t *testing.T) {
		route, _ := protojson.Marshal(paid("openai", "m", "v1"))
		u, _ := gated(t, answer(func(out http.ResponseWriter) {
			out.Header().Set("Agent-Runtime-Gateway", "route")
			out.WriteHeader(409)
			_, _ = fmt.Fprintf(out, `{"route":%s,"inlineImages":true}`, route)
		}))
		log = telling(u)
		if _, err := u.Call(t.Context(), pictured(paid("openai", "m", "v1")), none); err != nil {
			t.Fatal(err)
		}
		check(t, "lobehub")
	})
}
