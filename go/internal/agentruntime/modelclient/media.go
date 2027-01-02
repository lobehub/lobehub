package modelclient

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/lobehub/lobehub/go/pkg/modelruntime"
	"github.com/lobehub/lobehub/go/pkg/sharp"
)

const (
	// mediaKept is how many bytes of files are remembered, so that a picture is
	// not loaded again and has the same bytes in every request of a conversation.
	// Of a picture over the limits only what is sent counts.
	mediaKept = 256 << 20
	headsKept = 10_000
	// loading is how many files at once.
	loading = 8
)

// media loads the files of messages.
type media struct {
	web   *web
	agent string
	files *lru[*modelruntime.Media]
	heads *lru[*modelruntime.Head]
	// made names the content that is sent of a large picture, by address.
	made *lru[string]
	// loads and fits are under way. Who needs the same waits for them.
	loads flights[modelruntime.Asset]
	fits  flights[*modelruntime.Media]
	// fit is picture.Fit.
	fit func(source modelruntime.Media, maxEdge, maxBase64 int) (modelruntime.Media, int, error)
	// room is where the pictures are read.
	room *sharp.Room
	warn func(message string, args ...any)
}

// files answers a conversion from memory and notes what it lacks. The
// conversion then runs again.
type files struct {
	*media
	ctx  context.Context
	got  map[string]modelruntime.Asset
	want map[string]func() modelruntime.Asset
}

func (m *media) open(ctx context.Context) *files {
	return &files{media: m, ctx: ctx, got: map[string]modelruntime.Asset{}, want: map[string]func() modelruntime.Asset{}}
}

// Asset implements provider.Assets.
func (f *files) Asset(address string, need modelruntime.Need) (modelruntime.Asset, bool) {
	key := keyOf(address, need)
	if asset, ok := f.got[key]; ok {
		return asset, true
	}
	if need.Use == modelruntime.Headers {
		if head, ok := f.heads.get(address); ok {
			return modelruntime.Asset{Head: head}, true
		}
		f.want[key] = func() modelruntime.Asset { return modelruntime.Asset{Head: f.head(f.ctx, address)} }
		return modelruntime.Asset{}, false
	}
	f.want[key] = func() modelruntime.Asset {
		if need.Use == modelruntime.Picture {
			return f.picture(f.ctx, address, need)
		}
		return f.file(f.ctx, address, need)
	}
	return modelruntime.Asset{}, false
}

// keyOf tells needs apart. What is too much for one is not for another.
func keyOf(address string, need modelruntime.Need) string {
	return fmt.Sprintf("%d %d %d %s", need.Use, need.Limit, need.Within, address)
}

// Inline implements provider.Assets.
func (f *files) Inline(mime string, data []byte) (modelruntime.Asset, bool) {
	if modelruntime.FitsInline(data) {
		return modelruntime.Asset{}, false
	}
	picture := modelruntime.Media{MIME: mime, Data: data}
	key := contentKey(picture)
	if asset, ok := f.got[key]; ok {
		return asset, true
	}
	f.want[key] = func() modelruntime.Asset { return modelruntime.Asset{Sent: f.fitted(f.ctx, picture)} }
	return modelruntime.Asset{}, false
}

// fetch gets what the last conversion lacked. It is false when that was
// nothing.
func (f *files) fetch() bool {
	if len(f.want) == 0 {
		return false
	}
	var all sync.WaitGroup
	var mu sync.Mutex
	slots := make(chan struct{}, loading)
	for key, get := range f.want {
		all.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			asset := get()
			mu.Lock()
			defer mu.Unlock()
			f.got[key] = asset
		})
	}
	all.Wait()
	clear(f.want)
	return true
}

func contentKey(m modelruntime.Media) string {
	sum := sha256.Sum256(m.Data)
	return "content " + m.MIME + " " + hex.EncodeToString(sum[:])
}

// picture loads a file to be sent as base64. The original of a large one is not
// remembered: a few of them would push out what other conversations need.
func (m *media) picture(ctx context.Context, address string, need modelruntime.Need) modelruntime.Asset {
	if content, ok := m.made.get(address); ok {
		if kept, ok := m.files.get(content); ok {
			timed(ctx, keeping)()
			return modelruntime.Asset{Sent: kept}
		}
	}
	if kept, ok := m.files.get("file " + address); ok {
		timed(ctx, keeping)()
		return m.asSent(ctx, address, kept)
	}
	asset, err := join(ctx, &m.loads, keyOf(address, need), func(ctx context.Context) (modelruntime.Asset, error) {
		source, err := m.load(ctx, address, need)
		if err != nil {
			return modelruntime.Asset{}, err
		}
		asset := m.asSent(ctx, address, source)
		if asset.Sent == nil {
			m.files.put("file "+address, source, len(source.Data))
		}
		return asset, nil
	})
	asset.Err = err
	return asset
}

func (m *media) asSent(ctx context.Context, address string, source *modelruntime.Media) modelruntime.Asset {
	typed := modelruntime.Media{MIME: modelruntime.FileType(source.MIME, source.Data), Data: source.Data}
	sent := m.fitted(ctx, typed)
	if sent == nil {
		return modelruntime.Asset{Source: source}
	}
	m.made.put(address, contentKey(typed), 1)
	return modelruntime.Asset{Sent: sent}
}

// fitted is a picture within the limits for base64, nil when it is so already.
// Formats only sharp reads are sent as they came.
func (m *media) fitted(ctx context.Context, source modelruntime.Media) *modelruntime.Media {
	if modelruntime.FitsInline(source.Data) {
		return nil
	}
	key := contentKey(source)
	if kept, ok := m.files.get(key); ok {
		timed(ctx, keeping)()
		return kept
	}
	out, err := join(ctx, &m.fits, key, func(ctx context.Context) (*modelruntime.Media, error) {
		entered := timed(ctx, queueing)
		leave, err := m.room.Enter(ctx, source.Data)
		entered()
		if err != nil {
			return nil, err
		}
		defer leave()
		fitted := timed(ctx, resizing)
		out, _, err := m.fit(source, modelruntime.MaxImageEdge, modelruntime.MaxImageBase64)
		fitted()
		if err != nil {
			width, height, _ := modelruntime.ImageSize(source.Data)
			m.warn("a picture was not resized", "why", sharp.Why(err), "type", source.MIME, "bytes", len(source.Data), "width", width, "height", height, "error", err)
		}
		m.files.put(key, &out, len(out.Data))
		return &out, nil
	})
	if err != nil { // Nobody waits for the request any more.
		return &source
	}
	return out
}

// file loads a file to be sent as it is.
func (m *media) file(ctx context.Context, address string, need modelruntime.Need) modelruntime.Asset {
	key := "file " + address
	if need.Use == modelruntime.Video {
		key = "video " + address
	}
	if kept, ok := m.files.get(key); ok {
		timed(ctx, keeping)()
		if len(kept.Data) > need.Limit {
			return modelruntime.Asset{Err: modelruntime.ErrTooLarge}
		}
		return modelruntime.Asset{Source: kept}
	}
	asset, err := join(ctx, &m.loads, keyOf(address, need), func(ctx context.Context) (modelruntime.Asset, error) {
		source, err := m.load(ctx, address, need)
		if err != nil {
			return modelruntime.Asset{}, err
		}
		m.files.put(key, source, len(source.Data))
		return modelruntime.Asset{Source: source}, nil
	})
	asset.Err = err
	return asset
}

// load downloads a file. The request can go out without it, with a note to the
// model in its place, so that only the log says why.
func (m *media) load(ctx context.Context, address string, need modelruntime.Need) (*modelruntime.Media, error) {
	loaded := timed(ctx, downloading)
	source, err := m.download(ctx, address, need)
	loaded()
	if err != nil && ctx.Err() == nil {
		m.warn("a file was not loaded", "from", originOf(address), "error", err)
	}
	return source, err
}

// errTooSlow has the words of node-fetch for a download that ran out of time.
var errTooSlow = errors.New("Fetch failed: The operation was aborted.")

// download gets a file. Without a good status it would be the page of an error.
// Like TypeScript it asks for a type only of a video.
func (m *media) download(ctx context.Context, address string, need modelruntime.Need) (*modelruntime.Media, error) {
	failed := func(err error) error { return fetchFailed(address, err) }
	if need.Within > 0 {
		limited, cancel := context.WithTimeoutCause(ctx, need.Within, errTooSlow)
		defer cancel()
		ctx = limited
		failed = func(err error) error {
			if context.Cause(limited) == errTooSlow {
				return errTooSlow
			}
			return fetchFailed(address, err)
		}
	}
	answer, err := m.ask(ctx, http.MethodGet, address, m.web.media, m.agent)
	if err != nil {
		return nil, failed(err)
	}
	defer func() { _ = answer.Body.Close() }()
	video, kind := need.Use == modelruntime.Video, answer.Header.Get("Content-Type")
	if answer.StatusCode < 200 || answer.StatusCode > 299 {
		if video {
			return nil, fmt.Errorf("Failed to fetch video: %s", answer.Status)
		}
		return nil, fmt.Errorf("Failed to download file: HTTP %d", answer.StatusCode)
	}
	if video && !strings.HasPrefix(kind, "video/") {
		return nil, errors.New("URL does not point to a valid video file")
	}
	if answer.ContentLength > int64(need.Limit) {
		return nil, modelruntime.ErrTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(answer.Body, int64(need.Limit)+1))
	if err != nil {
		return nil, failed(err)
	}
	if len(data) > need.Limit {
		return nil, modelruntime.ErrTooLarge
	}
	return &modelruntime.Media{MIME: kind, Data: data}, nil
}

// head asks whether a file is there for everyone. A failure is remembered for
// this conversion only.
func (m *media) head(ctx context.Context, address string) *modelruntime.Head {
	defer timed(ctx, checking)()
	answer, err := m.ask(ctx, http.MethodHead, address, m.web.mediaHead, "LobeChat/1.0 (https://lobehub.com)")
	if err != nil {
		return &modelruntime.Head{Length: -1}
	}
	_ = answer.Body.Close()
	head := &modelruntime.Head{OK: answer.StatusCode >= 200 && answer.StatusCode < 300, Length: answer.ContentLength, MIME: answer.Header.Get("Content-Type")}
	if head.OK {
		m.heads.put(address, head, 1)
	}
	return head
}

func (m *media) ask(ctx context.Context, method, address string, through http.RoundTripper, agent string) (*http.Response, error) {
	// A connection keeps a piece of the address for as long as it waits for its next
	// request, and the address is a piece of the conversation.
	request, err := http.NewRequestWithContext(ctx, method, strings.Clone(address), nil)
	if err != nil {
		return nil, plain(err)
	}
	request.Header.Set("User-Agent", agent)
	client := m.web.client(modelruntime.PlainClient, false)
	client.Transport = through
	return m.web.do(ctx, client, modelruntime.PlainClient, request)
}

// fetchFailed words an error like ssrfSafeFetch, but names only the origin of
// a link: the rest can be a signature that opens the file.
func fetchFailed(address string, err error) error {
	if host, blocked := blockedHost(err); blocked {
		return fmt.Errorf("SSRF blocked: %s is not allowed. See: %s", host, "https://lobehub.com/docs/self-hosting/environment-variables/basic#ssrf-allow-private-ip-address")
	}
	return fmt.Errorf("Fetch failed: request to %s failed, reason: %w", originOf(address), err)
}

func originOf(address string) string {
	if u, err := url.Parse(address); err == nil {
		return u.Scheme + "://" + u.Host
	}
	return "the file"
}
