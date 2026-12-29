package modelclient

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gen2brain/avif"

	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
	"github.com/lobehub/lobehub/go/pkg/sharp"
)

func drawn(t *testing.T, width, height int) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// shown is a request with a file next to the question.
func (u *Upstream) shown(api, model string, kind string, addresses ...string) *engine.Request {
	route := u.route(api, "", js.Obj("apiKey", "k"))
	route.Model = model
	request := ask(route)
	parts := []any{js.Obj("text", "what is it", "type", "text")}
	for _, address := range addresses {
		parts = append(parts, js.Obj(kind, js.Obj("url", address), "type", kind))
	}
	request.Payload = request.Payload.With("messages", []any{js.Obj("content", parts, "role", "user")})
	return request
}

// library is a world with files, and a model that says no.
func library(t *testing.T, files http.HandlerFunc) (*Upstream, *world, *world) {
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { refuse(out, 400, "invalid request") })
	shelf := &world{answers: files}
	u.web.media, u.web.mediaHead = shelf, shelf
	return u, w, shelf
}

func TestPicturesAreLoadedOnce(t *testing.T) {
	small, large := drawn(t, 30, 20), drawn(t, 2400, 1200)
	u, w, shelf := library(t, func(out http.ResponseWriter, r *http.Request) {
		out.Header().Set("Content-Type", "image/png")
		if r.URL.Path == "/large" {
			_, _ = out.Write(large)
		} else {
			_, _ = out.Write(small)
		}
	})
	inline := "data:image/png;base64," + base64.StdEncoding.EncodeToString(drawn(t, 2100, 700))
	request := u.shown("anthropic", "claude-sonnet-4-5", "image_url", "https://files/small", "https://files/large", inline)
	for range 2 {
		_, err := u.Call(t.Context(), request, none)
		failureOf(t, err)
	}
	if len(shelf.said) != 2 || len(w.said) != 2 || w.said[0].body != w.said[1].body {
		t.Fatalf("%d downloads and %d requests", len(shelf.said), len(w.said))
	}
	value, _ := js.Parse(w.said[0].body)
	messages, _ := js.AsArray(js.AsObject(value).Get("messages"))
	parts, _ := js.AsArray(js.AsObject(messages[0]).Get("content"))
	var sizes []image.Point
	for _, part := range parts[1:] {
		data, _ := base64.StdEncoding.DecodeString(js.AsString(js.AsObject(js.AsObject(part).Get("source")).Get("data")))
		m, err := sharp.Decode(data)
		if err != nil {
			t.Fatal(err)
		}
		sizes = append(sizes, m.Bounds().Size())
	}
	if len(sizes) != 3 || sizes[0] != image.Pt(30, 20) || sizes[1] != image.Pt(2000, 1000) || sizes[2] != image.Pt(2000, 667) {
		t.Errorf("%v", sizes)
	}
}

// Claude takes no AVIF. One within the limits is left out, and a larger one
// becomes a PNG while it is made smaller.
func TestLargeAVIFReachesClaude(t *testing.T) {
	var file bytes.Buffer
	if err := avif.Encode(&file, image.NewNRGBA(image.Rect(0, 0, 2400, 1200))); err != nil {
		t.Fatal(err)
	}
	u, w, _ := library(t, func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Content-Type", "image/avif")
		_, _ = out.Write(file.Bytes())
	})
	_, err := u.Call(t.Context(), u.shown("anthropic", "claude-sonnet-4-5", "image_url", "https://files/large"), none)
	failureOf(t, err)
	value, _ := js.Parse(w.said[0].body)
	messages, _ := js.AsArray(js.AsObject(value).Get("messages"))
	parts, _ := js.AsArray(js.AsObject(messages[0]).Get("content"))
	if len(parts) != 2 {
		t.Fatalf("the picture is missing: %d parts", len(parts))
	}
	source := js.AsObject(js.AsObject(parts[1]).Get("source"))
	data, _ := base64.StdEncoding.DecodeString(js.AsString(source.Get("data")))
	if m, err := sharp.Decode(data); source.Get("media_type") != "image/png" || err != nil || m.Bounds().Size() != image.Pt(2000, 1000) {
		t.Errorf("%v, %v", source.Get("media_type"), err)
	}
}

// pictures asks for files the way a conversion does.
func pictures(ctx context.Context, m *media, addresses ...string) []modelruntime.Asset {
	f := m.open(ctx)
	for {
		out := make([]modelruntime.Asset, len(addresses))
		for i, address := range addresses {
			out[i], _ = f.Asset(address, modelruntime.Need{Use: modelruntime.Picture, Limit: modelruntime.DownloadLimit})
		}
		if !f.fetch() {
			return out
		}
	}
}

// counted counts how often pictures are encoded.
func counted(m *media) *atomic.Int64 {
	var times atomic.Int64
	fit := m.fit
	m.fit = func(source modelruntime.Media, edge, size int) (modelruntime.Media, int, error) {
		times.Add(1)
		return fit(source, edge, size)
	}
	return &times
}

func waitFor(t *testing.T, met func() bool) {
	t.Helper()
	for range 2000 {
		if met() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("it did not happen")
}

func (f *flights[V]) waiting(key string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	if one := f.open[key]; one != nil {
		return one.waiting
	}
	return 0
}

func TestANewPictureInTwoRequestsIsMadeOnce(t *testing.T) {
	large, both := drawn(t, 2400, 1200), make(chan struct{})
	u, _, shelf := library(t, func(out http.ResponseWriter, _ *http.Request) {
		<-both
		_, _ = out.Write(large)
	})
	times := counted(u.media)
	key := keyOf("https://files/new", modelruntime.Need{Use: modelruntime.Picture, Limit: modelruntime.DownloadLimit})
	gone, leave := context.WithCancel(t.Context())
	var all sync.WaitGroup
	all.Go(func() { pictures(gone, u.media, "https://files/new") })
	waitFor(t, func() bool { shelf.mu.Lock(); defer shelf.mu.Unlock(); return len(shelf.said) == 1 })
	got := make([][]modelruntime.Asset, 3)
	for i := range got {
		all.Go(func() { got[i] = pictures(t.Context(), u.media, "https://files/new") })
	}
	waitFor(t, func() bool { return u.media.loads.waiting(key) == 4 })
	// The one who asked first gives up. The others still get the file.
	leave()
	waitFor(t, func() bool { return u.media.loads.waiting(key) == 3 })
	close(both)
	all.Wait()
	if len(shelf.said) != 1 || times.Load() != 1 {
		t.Errorf("%d downloads, encoded %d times", len(shelf.said), times.Load())
	}
	for _, assets := range got {
		if assets[0].Err != nil || assets[0].Sent == nil || assets[0].Sent != got[0][0].Sent {
			t.Errorf("%+v", assets[0])
		}
	}
}

// Conversations that take turns must not push out each other's pictures as
// long as what is sent of them fits.
// heavy is a PNG that would take 2 GiB: 16 bits a sample, and interlaced.
func heavy() []byte {
	out := []byte("\x89PNG\r\n\x1a\n")
	for _, chunk := range []string{"IHDR\x00\x00\x3f\xff\x00\x00\x3f\xff\x10\x06\x00\x00\x01", "IDAT\x78\x9c"} {
		out = binary.BigEndian.AppendUint32(out, uint32(len(chunk)-4))
		out = binary.BigEndian.AppendUint32(append(out, chunk...), crc32.ChecksumIEEE([]byte(chunk)))
	}
	return out
}

// Somebody has to see that the limit for the memory kept a picture.
func TestTheLogSaysWhyAPictureIsKept(t *testing.T) {
	u, _, _ := library(t, func(out http.ResponseWriter, _ *http.Request) { _, _ = out.Write(heavy()) })
	var said string
	u.media.warn = func(message string, args ...any) { said = fmt.Sprintln(append([]any{message}, args...)...) }
	for _, asset := range pictures(t.Context(), u.media, "https://files/heavy") {
		if asset.Sent == nil || !bytes.Equal(asset.Sent.Data, heavy()) {
			t.Errorf("%+v", asset)
		}
	}
	if !strings.HasPrefix(said, "a picture was not resized why memory type image/png") || !strings.Contains(said, "width 16383 height 16383") {
		t.Error(said)
	}
}

// The request goes out without the file, so that only the log tells of it. A
// link can have a signature that opens the file.
func TestTheLogSaysWhyAFileIsMissing(t *testing.T) {
	for want, answer := range map[string]http.HandlerFunc{
		"HTTP 403":  func(out http.ResponseWriter, _ *http.Request) { out.WriteHeader(403) },
		"too large": func(out http.ResponseWriter, _ *http.Request) { out.Header().Set("Content-Length", "104857601") },
		"redirect": func(out http.ResponseWriter, _ *http.Request) {
			out.Header().Set("Location", "https://files/%zz?signature=2")
			out.WriteHeader(302)
		},
	} {
		u, _, _ := library(t, answer)
		var said []string
		u.media.warn = func(message string, args ...any) {
			said = append(said, fmt.Sprintln(append([]any{message}, args...)...))
		}
		for _, use := range []modelruntime.Use{modelruntime.Picture, modelruntime.Content} {
			said = nil
			need := modelruntime.Need{Use: use, Limit: modelruntime.DownloadLimit}
			if use == modelruntime.Picture {
				u.media.picture(t.Context(), "https://files/a?signature=1", need)
			} else {
				u.media.file(t.Context(), "https://files/a?signature=1", need)
			}
			if len(said) != 1 || !strings.Contains(said[0], want) || !strings.Contains(said[0], "https://files") || strings.Contains(said[0], "signature") {
				t.Errorf("%s: %q", want, said)
			}
		}
	}
	// Nobody needs to know of a file that was no longer wanted.
	u, _, _ := library(t, func(http.ResponseWriter, *http.Request) {})
	u.media.warn = func(message string, args ...any) { t.Error(message, args) }
	stopped, stop := context.WithCancel(t.Context())
	stop()
	u.media.file(stopped, "https://files/a", modelruntime.Need{Limit: 100})
}

func TestLargeOriginalsAreNotKept(t *testing.T) {
	large := append(drawn(t, 2400, 1200), make([]byte, 1<<20)...)
	u, _, shelf := library(t, func(out http.ResponseWriter, r *http.Request) {
		_, _ = out.Write(append(bytes.Clone(large), r.URL.Path...))
	})
	u.media.files = newLRU[*modelruntime.Media](4 << 20)
	times := counted(u.media)
	for range 3 {
		for _, talk := range []string{"a", "b"} {
			for _, asset := range pictures(t.Context(), u.media, "https://files/"+talk+"/1", "https://files/"+talk+"/2", "https://files/"+talk+"/3") {
				if asset.Sent == nil || asset.Err != nil {
					t.Fatalf("%+v", asset)
				}
			}
		}
	}
	if len(shelf.said) != 6 || times.Load() != 6 {
		t.Errorf("%d downloads, encoded %d times", len(shelf.said), times.Load())
	}
}

func TestLinksForGemini(t *testing.T) {
	small := drawn(t, 30, 20)
	u, w, shelf := library(t, func(out http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/gone" && r.Method == http.MethodHead {
			out.WriteHeader(403)
			return
		}
		out.Header().Set("Content-Type", "image/png")
		out.Header().Set("Content-Length", strconv.Itoa(len(small)))
		if r.Method == http.MethodGet {
			_, _ = out.Write(small)
		}
	})
	for range 2 {
		_, err := u.Call(t.Context(), u.shown("google", "gemini-3-pro-preview", "image_url", "https://files/open", "https://files/gone"), none)
		failureOf(t, err)
	}
	var asked []string
	for _, s := range shelf.said {
		if s.header.Get("User-Agent") == "" {
			t.Error("no user agent")
		}
		asked = append(asked, s.path)
	}
	// The link that is open for all is never loaded. The answer that it is not is asked for again.
	if got := strings.Join(asked, " "); strings.Count(got, "/open") != 1 || strings.Count(got, "/gone") != 3 {
		t.Errorf("asked for %s", got)
	}
	if body := w.said[0].body; !strings.Contains(body, `"fileUri":"https://files/open"`) || !strings.Contains(body, "inlineData") {
		t.Errorf("%.300s", body)
	}
}

// A file that is gone stays in the history. The request goes out without it.
func TestFilesThatDoNotCome(t *testing.T) {
	unreachable := func(out http.ResponseWriter, _ *http.Request) { out.WriteHeader(599) }
	forbidden := func(out http.ResponseWriter, _ *http.Request) { out.WriteHeader(403) }
	large := func(out http.ResponseWriter, _ *http.Request) { out.Header().Set("Content-Length", "104857601") }
	for _, test := range []struct {
		name             string
		answer           http.HandlerFunc
		api, model, kind string
		want             string
	}{
		{"unreachable", unreachable, "anthropic", "claude-sonnet-4-5", "image_url", "[Image omitted: the image could not be downloaded]"},
		{"forbidden", forbidden, "anthropic", "claude-sonnet-4-5", "image_url", "[Image omitted: the image could not be downloaded]"},
		{"too large", large, "anthropic", "claude-sonnet-4-5", "image_url", "[Image omitted: the image is too large to send to the model]"},
		{"unreachable", unreachable, "google", "gemini-2.5-pro", "image_url", "[image omitted: the image could not be downloaded]"},
		{"forbidden", forbidden, "google", "gemini-3-pro", "video_url", "[video omitted: the video could not be downloaded]"},
		{"unreachable", unreachable, "google", "gemini-3-pro", "audio_url", "[audio omitted: the audio could not be downloaded]"},
	} {
		u, w, _ := library(t, test.answer)
		_, err := u.Call(t.Context(), u.shown(test.api, test.model, test.kind, "https://files/a?signature=1"), none)
		failureOf(t, err)
		if len(w.said) != 1 || !strings.Contains(w.said[0].body, test.want) || strings.Contains(w.said[0].body, "signature=1") {
			t.Errorf("%s %s %s: %d requests, %.500s", test.name, test.api, test.kind, len(w.said), w.said[0].body)
		}
	}
	u, w, _ := library(t, large)
	_, err := u.Call(t.Context(), u.shown("google", "gemini-2.5-pro", "image_url", "https://files/a?signature=1"), none)
	if refused := refusalOf(t, err); !strings.Contains(refused.Message, "exceeds") || strings.Contains(refused.Message, "signature") || len(w.said) != 0 {
		t.Errorf("%+v after %d requests", refused, len(w.said))
	}
	// Private addresses are refused for links, even where a user may name one as an endpoint.
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("the file was asked for") }))
	defer server.Close()
	for _, env := range []map[string]string{nil, {"SSRF_ALLOW_PRIVATE_IP_ADDRESS": "0"}} {
		u = newUpstream(t, Config{}, env)
		if err := u.media.file(t.Context(), server.URL+"/a?signature=1", modelruntime.Need{Limit: 100}).Err; err == nil || !strings.HasPrefix(err.Error(), "SSRF blocked: 127.0.0.1 is not allowed") {
			t.Error(env, err)
		}
		if head := u.media.head(t.Context(), server.URL); head.OK {
			t.Error(env, "a private link was checked")
		}
	}
}

func TestNoFilesWithoutAKey(t *testing.T) {
	u, _, shelf := library(t, func(http.ResponseWriter, *http.Request) {})
	request := u.shown("anthropic", "claude-sonnet-4-5", "image_url", "https://files/a")
	request.Route.Credential = nil
	_, err := u.Call(t.Context(), request, none)
	if refusalOf(t, err); len(shelf.said) != 0 {
		t.Errorf("%d downloads", len(shelf.said))
	}
}

func TestVideosAreChecked(t *testing.T) {
	kind, status := "video/mp4", 200
	u, _, _ := library(t, func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Content-Type", kind)
		out.WriteHeader(status)
	})
	if err := u.media.file(t.Context(), "https://files/1", modelruntime.Need{Use: modelruntime.Video, Limit: 100}).Err; err != nil {
		t.Error(err)
	}
	kind = "text/html"
	if err := u.media.file(t.Context(), "https://files/2", modelruntime.Need{Use: modelruntime.Video, Limit: 100}).Err; err == nil {
		t.Error("a page is no video")
	}
	if err := u.media.file(t.Context(), "https://files/2", modelruntime.Need{Limit: 100}).Err; err != nil {
		t.Error(err)
	}
	kind, status = "video/mp4", 404
	if err := u.media.file(t.Context(), "https://files/3", modelruntime.Need{Use: modelruntime.Video, Limit: 100}).Err; err == nil {
		t.Error("a missing video was taken")
	}
}

func TestMemoryIsBounded(t *testing.T) {
	kept := newLRU[*modelruntime.Media](100)
	for _, key := range []string{"a", "b", "c"} {
		kept.put(key, &modelruntime.Media{}, 40)
	}
	_, a := kept.get("a")
	_, b := kept.get("b")
	kept.put("d", &modelruntime.Media{}, 40)
	_, c := kept.get("c")
	kept.put("huge", &modelruntime.Media{}, 101)
	_, d := kept.get("d")
	if a || !b || c || !d || kept.used != 80 {
		t.Errorf("a %t, b %t, c %t, d %t, %d used", a, b, c, d, kept.used)
	}
	kept.put("d", &modelruntime.Media{}, 10)
	if kept.used != 50 || kept.order.Len() != 2 {
		t.Errorf("%d used by %d", kept.used, kept.order.Len())
	}
}

// Whoever stops the turn ends the download as well. That is no file that is
// gone: nothing is sent without it.
func TestStopWhileLoading(t *testing.T) {
	for _, test := range []struct{ api, model, kind string }{
		{"anthropic", "claude-sonnet-4-5", "image_url"},
		{"bedrock", "claude-sonnet-4-5", "image_url"},
		{"google", "gemini-2.5-pro", "image_url"},
		{"google", "gemini-3-pro", "video_url"},
		{"google", "gemini-3-pro", "audio_url"},
	} {
		ctx, cancel := context.WithCancel(t.Context())
		u, w, _ := library(t, func(out http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				cancel()
				out.WriteHeader(404)
			}
		})
		request := u.shown(test.api, test.model, test.kind, "https://files/a", "https://files/b")
		if _, err := u.Call(ctx, request, none); err != context.Canceled || len(w.said) != 0 {
			t.Errorf("%s %s: %v after %d requests", test.api, test.kind, err, len(w.said))
		}
	}
}

// The upstream refused the address of an image. Whoever stops the turn while
// the image is loaded instead does not pay for a second request.
func TestStopBeforeResending(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) {
		refuse(out, 400, "Failed to download image from https://files/a")
	})
	shelf := &world{answers: func(out http.ResponseWriter, _ *http.Request) { cancel(); _, _ = out.Write([]byte("RIFF file")) }}
	u.web.media, u.web.mediaHead = shelf, shelf
	_, err := u.Call(ctx, u.shown("openai", "gpt-4o", "image_url", "https://files/a"), none)
	if !errors.Is(err, context.Canceled) || len(shelf.said) != 1 || len(w.said) != 1 {
		t.Errorf("%v after %d downloads and %d requests", err, len(shelf.said), len(w.said))
	}
}
