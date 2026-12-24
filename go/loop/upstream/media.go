package upstream

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/loop/provider"
)

const (
	// mediaKept is how many bytes of files are remembered, so that a picture is
	// not loaded again and has the same bytes in every request of a conversation.
	// Of a picture over the limits only what is sent counts.
	mediaKept = 256 << 20
	headsKept = 10_000
	// videoTime is the limit of videoToBase64.ts.
	videoTime = 30 * time.Second
	// loading and encoding are how many files at once.
	loading  = 8
	encoding = 2
)

// media loads the files of messages.
type media struct {
	web   *web
	agent string
	files *lru[*provider.Media]
	heads *lru[*provider.Head]
	// made names the content that is sent of a large picture, by address.
	made *lru[string]
	// loads and fits are under way. Who needs the same waits for them.
	loads flights[provider.Asset]
	fits  flights[*provider.Media]
	// fit is picture.Fit.
	fit func(source provider.Media, maxEdge, maxBase64 int) (provider.Media, int, error)
	// encoders limits how much memory and time pictures take.
	encoders chan struct{}
	warn     func(message string, args ...any)
}

// files answers a conversion from memory and notes what it lacks. The
// conversion then runs again.
type files struct {
	*media
	ctx  context.Context
	got  map[string]provider.Asset
	want map[string]func() provider.Asset
}

func (m *media) open(ctx context.Context) *files {
	return &files{media: m, ctx: ctx, got: map[string]provider.Asset{}, want: map[string]func() provider.Asset{}}
}

// Asset implements provider.Assets.
func (f *files) Asset(address string, use provider.Use) (provider.Asset, bool) {
	key := strconv.Itoa(int(use)) + " " + address
	if asset, ok := f.got[key]; ok {
		return asset, true
	}
	if use == provider.Headers {
		if head, ok := f.heads.get(address); ok {
			return provider.Asset{Head: head}, true
		}
		f.want[key] = func() provider.Asset { return provider.Asset{Head: f.head(f.ctx, address)} }
		return provider.Asset{}, false
	}
	f.want[key] = func() provider.Asset {
		if use == provider.Picture {
			return f.picture(f.ctx, address)
		}
		return f.file(f.ctx, address, use == provider.Video)
	}
	return provider.Asset{}, false
}

// Inline implements provider.Assets.
func (f *files) Inline(mime string, data []byte) (provider.Asset, bool) {
	if provider.FitsInline(data) {
		return provider.Asset{}, false
	}
	picture := provider.Media{MIME: mime, Data: data}
	key := contentKey(picture)
	if asset, ok := f.got[key]; ok {
		return asset, true
	}
	f.want[key] = func() provider.Asset { return provider.Asset{Sent: f.fitted(f.ctx, picture)} }
	return provider.Asset{}, false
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

func contentKey(m provider.Media) string {
	sum := sha256.Sum256(m.Data)
	return "content " + m.MIME + " " + hex.EncodeToString(sum[:])
}

// picture loads a file to be sent as base64. The original of a large one is not
// remembered: a few of them would push out what other conversations need.
func (m *media) picture(ctx context.Context, address string) provider.Asset {
	if content, ok := m.made.get(address); ok {
		if kept, ok := m.files.get(content); ok {
			return provider.Asset{Sent: kept}
		}
	}
	if kept, ok := m.files.get("file " + address); ok {
		return m.asSent(ctx, address, kept)
	}
	asset, err := m.loads.do(ctx, "picture "+address, func(ctx context.Context) (provider.Asset, error) {
		source, err := m.download(ctx, address, false)
		if err != nil {
			return provider.Asset{}, err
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

func (m *media) asSent(ctx context.Context, address string, source *provider.Media) provider.Asset {
	typed := provider.Media{MIME: provider.FileType(source.MIME, source.Data), Data: source.Data}
	sent := m.fitted(ctx, typed)
	if sent == nil {
		return provider.Asset{Source: source}
	}
	m.made.put(address, contentKey(typed), 1)
	return provider.Asset{Sent: sent}
}

// fitted is a picture within the limits for base64, nil when it is so already.
// Formats only sharp reads are sent as they came.
func (m *media) fitted(ctx context.Context, source provider.Media) *provider.Media {
	if provider.FitsInline(source.Data) {
		return nil
	}
	key := contentKey(source)
	if kept, ok := m.files.get(key); ok {
		return kept
	}
	out, err := m.fits.do(ctx, key, func(ctx context.Context) (*provider.Media, error) {
		select {
		case m.encoders <- struct{}{}:
			defer func() { <-m.encoders }()
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		out, _, err := m.fit(source, provider.MaxImageEdge, provider.MaxImageBase64)
		if err != nil {
			m.warn("a picture was not resized", "type", source.MIME, "bytes", len(source.Data), "error", err)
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
func (m *media) file(ctx context.Context, address string, video bool) provider.Asset {
	key := "file " + address
	if video {
		key = "video " + address
	}
	if kept, ok := m.files.get(key); ok {
		return provider.Asset{Source: kept}
	}
	asset, err := m.loads.do(ctx, key, func(ctx context.Context) (provider.Asset, error) {
		source, err := m.download(ctx, address, video)
		if err == nil {
			m.files.put(key, source, len(source.Data))
		}
		return provider.Asset{Source: source}, err
	})
	asset.Err = err
	return asset
}

// download gets a file. Like TypeScript it asks for a good status and a type
// only of a video.
func (m *media) download(ctx context.Context, address string, video bool) (*provider.Media, error) {
	if video {
		limited, cancel := context.WithTimeout(ctx, videoTime)
		defer cancel()
		ctx = limited
	}
	answer, err := m.ask(ctx, http.MethodGet, address, m.web.media, m.agent)
	if err != nil {
		return nil, fetchFailed(address, err)
	}
	defer func() { _ = answer.Body.Close() }()
	kind := answer.Header.Get("Content-Type")
	if video && (answer.StatusCode < 200 || answer.StatusCode > 299) {
		return nil, fmt.Errorf("Failed to fetch video: %s", answer.Status)
	}
	if video && !strings.HasPrefix(kind, "video/") {
		return nil, errors.New("URL does not point to a valid video file")
	}
	if answer.ContentLength > provider.DownloadLimit {
		return nil, provider.ErrTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(answer.Body, provider.DownloadLimit+1))
	if err != nil {
		return nil, fetchFailed(address, err)
	}
	if len(data) > provider.DownloadLimit {
		return nil, provider.ErrTooLarge
	}
	return &provider.Media{MIME: kind, Data: data}, nil
}

// head asks whether a file is there for everyone. A failure is remembered for
// this conversion only.
func (m *media) head(ctx context.Context, address string) *provider.Head {
	answer, err := m.ask(ctx, http.MethodHead, address, m.web.mediaHead, "LobeChat/1.0 (https://lobehub.com)")
	if err != nil {
		return &provider.Head{Length: -1}
	}
	_ = answer.Body.Close()
	head := &provider.Head{OK: answer.StatusCode >= 200 && answer.StatusCode < 300, Length: answer.ContentLength, MIME: answer.Header.Get("Content-Type")}
	if head.OK {
		m.heads.put(address, head, 1)
	}
	return head
}

func (m *media) ask(ctx context.Context, method, address string, through http.RoundTripper, agent string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, method, address, nil)
	if err != nil {
		return nil, plain(err)
	}
	request.Header.Set("User-Agent", agent)
	client := m.web.client(provider.PlainClient, "")
	client.Transport = through
	return m.web.do(ctx, client, provider.PlainClient, request)
}

// fetchFailed words an error like ssrfSafeFetch, but names only the origin of
// a link: the rest can be a signature that opens the file.
func fetchFailed(address string, err error) error {
	if host, blocked := blockedHost(err); blocked {
		return fmt.Errorf("SSRF blocked: %s is not allowed. See: %s", host, "https://lobehub.com/docs/self-hosting/environment-variables/basic#ssrf-allow-private-ip-address")
	}
	origin := "the file"
	if u, broken := url.Parse(address); broken == nil {
		origin = u.Scheme + "://" + u.Host
	}
	return fmt.Errorf("Fetch failed: request to %s failed, reason: %w", origin, err)
}
