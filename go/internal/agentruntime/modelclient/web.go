package modelclient

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/http/httpproxy"

	"github.com/lobehub/lobehub/go/pkg/modelruntime"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

// Limits of the TypeScript runtime's fetch and SDKs. The one on a whole
// call is in watch.go.
const (
	headerTime    = 300 * time.Second
	idleTime      = 300 * time.Second
	anthropicTime = 295 * time.Second
	// requestTime is for the headers of a call with a watch, which alone ends a
	// silence after them.
	requestTime = 600 * time.Second
)

// watchedKey marks the context of a request with a watch.
type watchedKey struct{}

// web holds the connections of the process.
type web struct {
	// open goes anywhere, through the proxy of the environment when Node would
	// use it. azure always uses that proxy, like the library it stands for.
	open, azure http.RoundTripper
	// user, userAzure are for addresses a user typed, media for links in messages
	// and mediaHead for the check whether Gemini can fetch a link itself.
	user, userAzure, media, mediaHead http.RoundTripper
	// host is the model gateway, inside the deployment's own network.
	host *http.Client

	// anthropicTime is the configured one. Zero is none.
	anthropicTime time.Duration
}

func newWeb(env func(string) (string, bool)) *web {
	get := func(name string) string { value, _ := env(name); return value }
	either := func(upper, lower string) string {
		if value := get(lower); value != "" {
			return value
		}
		return get(upper)
	}
	settings := &httpproxy.Config{
		HTTPProxy: either("HTTP_PROXY", "http_proxy"), HTTPSProxy: either("HTTPS_PROXY", "https_proxy"), NoProxy: either("NO_PROXY", "no_proxy"),
	}
	if settings.HTTPSProxy == "" {
		settings.HTTPSProxy = settings.HTTPProxy
	}
	proxy := settings.ProxyFunc()
	through := func(request *http.Request) (*url.URL, error) { return proxy(request.URL) }
	proxied := func(request *http.Request) bool { to, err := through(request); return err == nil && to != nil }
	// Node's fetch ignores the proxy variables unless it is told to use them.
	fetches := through
	if get("NODE_USE_ENV_PROXY") != "1" && get("NODE_ENV") != "development" {
		fetches = nil
	}

	allow := prefixes(splitList(get("SSRF_ALLOW_IP_ADDRESS_LIST")))
	// 0 is for a deployment that serves strangers.
	private := get("SSRF_ALLOW_PRIVATE_IP_ADDRESS")
	typed := &policy{allow: allow, deny: linkLocal, allowPrivate: private != "0"}
	w := &web{open: transport(nil, fetches), azure: transport(nil, through)}
	direct := transport(typed, nil)
	w.user, w.userAzure = &guard{policy: typed, direct: direct, open: w.open}, &guard{policy: typed, direct: direct, open: w.azure, proxied: proxied}
	if fetches != nil {
		w.user.(*guard).proxied = proxied
	}
	w.media = transport(&policy{allow: allow, allowPrivate: private == "1"}, nil)
	w.mediaHead = transport(&policy{}, nil)
	own := transport(nil, nil)
	own.IdleConnTimeout = shutdown.KeepIdle
	w.host = &http.Client{Transport: own, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if ms, err := strconv.Atoi(get("ANTHROPIC_CLIENT_TIMEOUT")); err == nil && ms > 0 {
		w.anthropicTime = time.Duration(ms) * time.Millisecond
	}
	return w
}

// transport keeps idle connections. Without a policy it connects anywhere.
func transport(p *policy, proxy func(*http.Request) (*url.URL, error)) *http.Transport {
	dial := (&net.Dialer{Timeout: connectTime, KeepAlive: keepAlive}).DialContext
	if p != nil {
		dial = p.dial
	}
	return &http.Transport{
		Proxy: proxy, DialContext: dial, TLSHandshakeTimeout: connectTime, ForceAttemptHTTP2: true,
		MaxIdleConns: 512, MaxIdleConnsPerHost: 64, IdleConnTimeout: 90 * time.Second,
	}
}

var crossOrigin = []string{"Authorization", "Proxy-Authorization", "Cookie", "Cookie2"}

// client is how a vendor's library sends. Requests to an address a user typed
// are guarded, wherever they are redirected.
func (w *web) client(kind modelruntime.Client, guarded bool) *http.Client {
	trip := w.open
	switch {
	case kind == modelruntime.AzureClient && guarded:
		trip = w.userAzure
	case kind == modelruntime.AzureClient:
		trip = w.azure
	case guarded:
		trip = w.user
	}
	return &http.Client{Transport: trip, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		last := via[len(via)-1].URL
		moved := next.URL.Scheme != last.Scheme || next.URL.Host != last.Host
		if kind == modelruntime.AWSClient || kind == modelruntime.AzureClient && moved {
			return http.ErrUseLastResponse
		}
		if len(via) > 20 {
			return errors.New("too many redirects")
		}
		next.Header.Del("Referer")
		if moved {
			for _, name := range crossOrigin {
				next.Header.Del(name)
			}
		}
		return nil
	}}
}

// lateError is a limit of the TypeScript runtime that ran out.
type lateError string

func (e lateError) Error() string { return string(e) }
func (lateError) Timeout() bool   { return true }

const (
	errHeaders = lateError("Headers Timeout Error")
	errIdle    = lateError("Body Timeout Error")
)

// headerLimit is how long a request waits for its headers. Zero is no limit.
func (w *web) headerLimit(ctx context.Context, kind modelruntime.Client) time.Duration {
	limit := headerTime
	switch kind {
	case modelruntime.AnthropicClient:
		if w.anthropicTime > 0 {
			return w.anthropicTime
		}
		limit = anthropicTime
	case modelruntime.GoogleClient, modelruntime.AWSClient, modelruntime.AzureClient:
		return 0
	}
	if ctx.Value(watchedKey{}) != nil {
		return requestTime
	}
	return limit
}

// do sends a request and waits for its headers. The caller closes the body.
func (w *web) do(ctx context.Context, client *http.Client, kind modelruntime.Client, request *http.Request) (*http.Response, error) {
	limit, idle := w.headerLimit(ctx, kind), idleTime
	if limit == 0 || ctx.Value(watchedKey{}) != nil {
		idle = 0
	}
	if client == w.host {
		// It may ask several channels first, and gives each the time above.
		limit = 0
	}
	ctx, cancel := context.WithCancelCause(ctx)
	if limit > 0 {
		timer := time.AfterFunc(limit, func() { cancel(errHeaders) })
		defer timer.Stop()
	}
	answer, err := client.Do(request.WithContext(ctx))
	if err != nil {
		if errors.Is(context.Cause(ctx), errHeaders) {
			err = errHeaders
		}
		cancel(nil)
		return nil, plain(err)
	}
	answer.Body = &patientBody{ReadCloser: answer.Body, ctx: ctx, cancel: cancel, limit: idle}
	return answer, nil
}

// plain takes the address off an error: it can hold a key, and no one who
// reads the error needs it.
func plain(err error) error {
	var wrapped *url.Error
	for errors.As(err, &wrapped) {
		err = wrapped.Err
	}
	if strings.HasPrefix(err.Error(), "failed to parse Location header") {
		return errRedirect // The words of net/http have the whole address.
	}
	return err
}

var errRedirect = errors.New("the redirect has no valid address")

// patientBody fails when nothing arrives for a while.
type patientBody struct {
	io.ReadCloser
	ctx    context.Context
	cancel context.CancelCauseFunc
	limit  time.Duration
}

func (b *patientBody) Read(p []byte) (int, error) {
	if b.limit > 0 {
		defer time.AfterFunc(b.limit, func() { b.cancel(errIdle) }).Stop()
	}
	n, err := b.ReadCloser.Read(p)
	if err != nil && errors.Is(context.Cause(b.ctx), errIdle) {
		err = errIdle
	}
	return n, err
}

func (b *patientBody) Close() error {
	err := b.ReadCloser.Close()
	b.cancel(nil)
	return err
}

// httpRequest makes one attempt out of a converted request.
func httpRequest(ctx context.Context, r *modelruntime.Request, version string) (*http.Request, error) {
	out, err := http.NewRequestWithContext(ctx, r.Method, r.URL, bytes.NewReader(r.Body))
	if err != nil {
		return nil, plain(err)
	}
	// Some upstreams refuse a request without a name or with the one Go gives.
	out.Header.Set("User-Agent", "lobehub/"+version)
	for _, h := range r.Headers {
		out.Header.Set(h.Name, h.Value)
	}
	return out, nil
}

// credentials are the headers that carry a key.
var credentials = []string{"Authorization", "Proxy-Authorization", "X-Api-Key", "Api-Key", "X-Goog-Api-Key", "Cookie"}
