package modelclient

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// shelves gives files of any size without holding them, and counts what is read.
type shelves struct {
	mu          sync.Mutex
	size        int64
	kind, head  string
	undeclared  bool
	asked, open int
	mostOpen    int
	read        int64
	withoutTime int
	longest     time.Duration
}

type shelfBody struct {
	io.Reader
	s    *shelves
	once sync.Once
}

func (b *shelfBody) Read(p []byte) (int, error) {
	n, err := b.Reader.Read(p)
	b.s.mu.Lock()
	b.s.read += int64(n)
	b.s.mu.Unlock()
	return n, err
}

func (b *shelfBody) Close() error {
	b.once.Do(func() { b.s.mu.Lock(); b.s.open--; b.s.mu.Unlock() })
	return nil
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) { clear(p); return len(p), nil }

func (s *shelves) RoundTrip(request *http.Request) (*http.Response, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked, s.open = s.asked+1, s.open+1
	s.mostOpen = max(s.mostOpen, s.open)
	if until, limited := request.Context().Deadline(); limited {
		s.longest = max(s.longest, time.Until(until))
	} else {
		s.withoutTime++
	}
	length := s.size
	if s.undeclared {
		length = -1
	}
	body := io.LimitReader(io.MultiReader(strings.NewReader(s.head), zeros{}), s.size)
	return &http.Response{
		StatusCode: 200, Status: "200 OK", ContentLength: length, Header: http.Header{"Content-Type": {s.kind}},
		Body: &shelfBody{Reader: body, s: s}, Request: request,
	}, nil
}

// Kimi's videos share one limit, so they are loaded one after the other, each
// with what the ones before it left.
func TestVideosForKimiShareALimit(t *testing.T) {
	const megabyte = 1 << 20
	for _, undeclared := range []bool{false, true} {
		u, w, _ := library(t, nil)
		s := &shelves{size: 40 * megabyte, kind: "video/mp4", undeclared: undeclared}
		u.web.media = s
		request := u.shown("moonshot", "kimi-k2.6", "video_url", "https://files/1", "https://files/2", "https://files/3", "https://files/4")
		request.Route.OptionsJson = `{"sdkType":"anthropic"}`
		_, err := u.Call(t.Context(), request, none)
		refused := refusalOf(t, err)
		if refused.Type != "InputFileTooLarge" || refused.Message != "Remote binary exceeds the 104857600-byte download limit" || len(w.said) != 0 {
			t.Errorf("%+v after %d requests", refused, len(w.said))
		}
		most := int64(80 * megabyte)
		if undeclared {
			most = 100*megabyte + 1
		}
		if s.asked != 3 || s.mostOpen != 1 || s.read > most {
			t.Errorf("%d downloads, %d at once, %d bytes", s.asked, s.mostOpen, s.read)
		}
		if s.withoutTime != 0 || s.longest > 30*time.Second {
			t.Errorf("%d downloads without a time limit, the longest is %v", s.withoutTime, s.longest)
		}
	}
}

func TestSmallVideosForKimiAreSent(t *testing.T) {
	u, w, _ := library(t, nil)
	// Its server does not say that it is a video. That matters elsewhere.
	s := &shelves{size: 3000, kind: "application/octet-stream", head: "\x00\x00\x00\x18ftypmp42"}
	u.web.media = s
	request := u.shown("moonshot", "kimi-k2.6", "video_url", "https://files/1", "https://files/2", "https://files/1")
	request.Route.OptionsJson = `{"sdkType":"anthropic"}`
	_, err := u.Call(t.Context(), request, none)
	failureOf(t, err)
	if s.asked != 2 || len(w.said) != 1 || strings.Count(w.said[0].body, `"media_type":"video/mp4"`) != 3 {
		t.Errorf("%d downloads, %.300s", s.asked, w.said[0].body)
	}
}

// OpenAI takes less of a sound than other files may have.
func TestLargeSoundsAreNotLoaded(t *testing.T) {
	for _, undeclared := range []bool{false, true} {
		u, w, _ := library(t, nil)
		s := &shelves{size: 50 << 20, kind: "audio/wav", undeclared: undeclared}
		u.web.media = s
		_, err := u.Call(t.Context(), u.shown("openai", "gpt-4o-audio-preview", "audio_url", "https://files/1"), none)
		refused := refusalOf(t, err)
		if refused.Type != "InputFileTooLarge" || refused.Message != "Remote binary exceeds the 20971520-byte download limit" || len(w.said) != 0 {
			t.Errorf("%+v after %d requests", refused, len(w.said))
		}
		if most := int64(20<<20 + 1); s.read > most || !undeclared && s.read > 0 {
			t.Errorf("%d bytes were read", s.read)
		}
	}
}

// What one caller may load is no answer for another.
func TestLimitsAreNotShared(t *testing.T) {
	u, _, _ := library(t, nil)
	s := &shelves{size: 3000}
	u.web.media = s
	less := modelruntime.Need{Limit: 2999}
	all := modelruntime.Need{Limit: 3000}
	for range 2 {
		if asset := u.media.file(t.Context(), "https://files/1", less); !errors.Is(asset.Err, modelruntime.ErrTooLarge) {
			t.Errorf("%+v", asset)
		}
		if asset := u.media.file(t.Context(), "https://files/1", all); asset.Err != nil || len(asset.Source.Data) != 3000 {
			t.Errorf("%+v", asset)
		}
	}
	f := u.media.open(t.Context())
	f.Asset("https://files/2", less)
	f.Asset("https://files/2", all)
	f.fetch()
	a, _ := f.Asset("https://files/2", less)
	b, _ := f.Asset("https://files/2", all)
	if a.Err == nil || b.Err != nil {
		t.Errorf("%v and %v", a.Err, b.Err)
	}
}

type stuck struct{}

func (stuck) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL.Path == "/silent" {
		<-request.Context().Done()
		return nil, request.Context().Err()
	}
	reader, writer := io.Pipe()
	context.AfterFunc(request.Context(), func() { _ = writer.CloseWithError(request.Context().Err()) })
	return &http.Response{StatusCode: 200, ContentLength: -1, Header: http.Header{}, Body: struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader([]byte("begun")), reader), reader}, Request: request}, nil
}

// The words are those of node-fetch, before and after the first byte.
func TestDownloadsThatTakeTooLong(t *testing.T) {
	u, _, _ := library(t, nil)
	u.web.media = stuck{}
	for _, address := range []string{"https://files/silent", "https://files/slow"} {
		asset := u.media.file(t.Context(), address, modelruntime.Need{Limit: 100, Within: 20 * time.Millisecond})
		if asset.Err == nil || asset.Err.Error() != "Fetch failed: The operation was aborted." {
			t.Errorf("%s: %v", address, asset.Err)
		}
	}
}

// The page of an error is not the file. A server that is down for a moment does
// not answer for the next call either.
func TestErrorPagesAreNoFiles(t *testing.T) {
	large := drawn(t, 2400, 1200)
	for _, c := range []struct {
		use        modelruntime.Use
		page, file []byte
	}{
		{modelruntime.Content, []byte("<html>no"), []byte("RIFF file")},
		{modelruntime.Picture, []byte("<html>no"), []byte("RIFF file")},
		{modelruntime.Picture, drawn(t, 2300, 10), large},
	} {
		down := true
		u, _, shelf := library(t, func(out http.ResponseWriter, _ *http.Request) {
			if down {
				out.WriteHeader(503)
				_, _ = out.Write(c.page)
				return
			}
			_, _ = out.Write(c.file)
		})
		get := func() modelruntime.Asset {
			f := u.media.open(t.Context())
			need := modelruntime.Need{Use: c.use, Limit: modelruntime.DownloadLimit}
			f.Asset("https://files/1", need)
			f.fetch()
			asset, _ := f.Asset("https://files/1", need)
			return asset
		}
		if page := get(); page.Err == nil || page.Err.Error() != "Failed to download file: HTTP 503" || page.Source != nil || page.Sent != nil {
			t.Errorf("%d: the page of an error is %+v", c.use, page)
		}
		down = false
		for range 2 {
			if file := get(); file.Err != nil || file.Source == nil && file.Sent == nil {
				t.Errorf("%d: %v", c.use, file.Err)
			}
		}
		if len(shelf.said) != 2 {
			t.Errorf("%d: %d downloads", c.use, len(shelf.said))
		}
	}
}
