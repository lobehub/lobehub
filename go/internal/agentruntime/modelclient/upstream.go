package modelclient

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelbank"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/sharp"
)

type Config struct {
	// Version is LobeHub's version, part of some headers.
	Version string
	// Catalog is the model list, nil for the one built in.
	Catalog *modelbank.Catalog
	// HostURL is LobeHub Server with the model gateway, and ServiceToken the key
	// for it. Without them a billed route is refused.
	HostURL, ServiceToken string
	// Certificate is shown instead of the key when HostURL begins with https://.
	Certificate *mtls.Certificate
	// Vaults may be nil where nobody connects ChatGPT or SuperGrok.
	Vaults Vaults
	Log    *slog.Logger
	// Env looks up an environment variable, os.LookupEnv unless set.
	Env func(name string) (string, bool)
	Now func() time.Time
}

// Upstream sends model requests. It implements engine.Models.
type Upstream struct {
	Config
	vault *vault
	web   *web
	// The rest is remembered for the life of the process: tokens by account, the
	// place in a list of keys, who renews the tokens of a provider.
	copilots *lru[*modelruntime.CopilotTokens]
	vertex   *lru[*vertexToken]
	google   *lru[*googleAccount]
	turns    *lru[*counter]
	renewals *lru[*sync.Mutex]
	// moved are the routes a gateway chose, by turn and the route it had.
	moved    *lru[*agentruntimev1.ModelRoute]
	media    *media
	plans    plans
	sleep    func(context.Context, time.Duration) error
	random   func() float64
	patience patience
	// googleClient gets tokens for the deployment. It may reach the metadata
	// server of the machine, which connections to users' addresses may not.
	googleClient *http.Client
	// slow is slowBuilding.
	slow time.Duration
}

var _ engine.Models = (*Upstream)(nil)

// accounts is how many accounts' tokens are remembered.
const accounts = 10_000

func New(c Config) (*Upstream, error) {
	if c.Version == "" {
		return nil, errors.New("the version of LobeHub is required")
	}
	if (c.HostURL == "") != (c.ServiceToken == "") && !c.Certificate.ShownTo(c.HostURL) {
		return nil, errors.New("the model gateway needs both an address and a service token")
	}
	if c.Env == nil {
		c.Env = os.LookupEnv
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Log == nil {
		c.Log = slog.Default()
	}
	active, _ := c.Env("KEY_VAULTS_SECRET")
	fallback, _ := c.Env("KEY_VAULTS_FALLBACK_SECRET")
	vault, err := newVault(active, fallback)
	if err != nil {
		return nil, err
	}
	connections := newWeb(c.Env)
	if c.Certificate.ShownTo(c.HostURL) {
		c.ServiceToken = ""
		connections.host.Transport = c.Certificate.TransportLike(transport(nil, nil))
	}
	u := &Upstream{
		slow: slowBuilding, Config: c, vault: vault, web: connections, patience: newPatience(c.Env), sleep: pause, random: rand.Float64,
		copilots: newLRU[*modelruntime.CopilotTokens](accounts), vertex: newLRU[*vertexToken](accounts), google: newLRU[*googleAccount](accounts), turns: newLRU[*counter](accounts),
		renewals: newLRU[*sync.Mutex](accounts), moved: newLRU[*agentruntimev1.ModelRoute](accounts),
		googleClient: &http.Client{Timeout: 30 * time.Second},
	}
	u.media = &media{
		web: u.web, agent: "lobehub/" + c.Version, files: newLRU[*modelruntime.Media](mediaKept), heads: newLRU[*modelruntime.Head](headsKept), made: newLRU[string](headsKept),
		room: sharp.NewRoom(), fit: sharp.Fit, warn: c.Log.Warn,
	}
	return u, nil
}

func pause(ctx context.Context, wait time.Duration) error {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// Call implements engine.Models.
func (u *Upstream) Call(ctx context.Context, request *engine.Request, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	if request.Route.GetBilled() {
		return u.billed(ctx, request, emit)
	}
	return u.fallThrough(ctx, request, emit)
}

// chat is ModelRuntime.chat on one channel.
func (u *Upstream) chat(ctx context.Context, request *engine.Request, ch *channel, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	var refusals modelruntime.CopilotRetry
	for {
		if ch.copilot != nil {
			token, err := ch.copilot.Token(ctx)
			if err != nil {
				return nil, plain(err)
			}
			ch.call.Route.APIKey = token
		}
		converted, err := u.convert(ctx, request, ch)
		if err != nil {
			return nil, err
		}
		asked := time.Now()
		completion, err := u.exchange(ctx, request, ch, converted, emit)
		var failure *modelruntime.Failure
		if completion != nil || !errors.As(err, &failure) {
			return completion, err
		}
		if failure.ImagesRefused {
			u.imagesRefused(request, ch.route, asked)
			ch.call.InlineImages = true
			continue
		}
		if ch.copilot == nil {
			return nil, err
		}
		again, wait, renew := refusals.Next(failure.Status, ch.copilot.GitHubToken != "")
		if !again {
			return nil, err
		}
		if renew {
			ch.copilot.Invalidate(ch.call.Route.APIKey)
		}
		if err := u.sleep(ctx, wait); err != nil {
			return nil, err
		}
	}
}

// imagesRefused logs that a request goes out once more because the vendor could
// not load an image by its address. Nobody else sees that: the turn goes on, only
// later.
func (u *Upstream) imagesRefused(request *engine.Request, route *agentruntimev1.ModelRoute, asked time.Time) {
	u.Log.Info("a vendor could not load the images of a request, it goes out again with the images inside",
		append(about(request, route), "refusedAfterMs", time.Since(asked).Milliseconds())...)
}

// convert builds the request. One that cannot be built is an error the turn can
// end with.
func (u *Upstream) convert(ctx context.Context, request *engine.Request, ch *channel) (*modelruntime.Request, error) {
	spent, began := &effort{}, time.Now()
	defer func() { spent.tell(u.Log, u.slow, time.Since(began), request, ch.route) }()
	ctx = spent.measured(ctx)
	files := u.media.open(ctx)
	ch.call.Assets = files
	converted, err := modelruntime.Convert(&ch.call)
	for files.fetch() {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		converted, err = modelruntime.Convert(&ch.call)
	}
	var missing *modelruntime.MissingError
	var unsupported *modelruntime.UnsupportedError
	if errors.As(err, &missing) || errors.As(err, &unsupported) {
		return nil, misfit("%v", err)
	}
	if err == nil && request.Sent != nil {
		// Only the body: the address and the headers belong to the deployment.
		request.Sent(converted.Body)
	}
	return converted, err
}

// exchange sends a converted request and reads the answer.
func (u *Upstream) exchange(ctx context.Context, request *engine.Request, ch *channel, r *modelruntime.Request, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	if !r.Streams() {
		ch.watch.document()
	}
	asks(request, r)
	answer, err := u.send(ctx, ch, r)
	if err != nil {
		return nil, u.unanswered(ctx, ch, r, err)
	}
	defer func() { _ = answer.Body.Close() }()
	options := u.reading(request, ch)
	options.Continue = func(token string) (*http.Response, error) {
		next, err := r.After(token)
		if err != nil {
			return nil, err
		}
		_ = answer.Body.Close()
		answered, err := u.send(ctx, ch, next)
		if err != nil {
			return nil, err
		}
		answer = answered
		return answer, nil
	}
	return r.Read(ctx, answer, options, emit)
}

func (u *Upstream) reading(request *engine.Request, ch *channel) modelruntime.ReadOptions {
	options := modelruntime.ReadOptions{
		StartedAt: request.StartedAt, Provider: ch.call.Route.Provider, Model: request.Model, Attempt: request.Attempt, MaxAttempts: request.MaxAttempts, Now: u.Now,
	}
	if ch.watch != nil {
		options.Heard = ch.watch.heard
	}
	return options
}

// asks says what kind of answer the request asks for.
func asks(request *engine.Request, r *modelruntime.Request) {
	if request.Asked != nil {
		request.Asked(!r.Streams())
	}
}

// unanswered is the error of a request without an answer.
func (u *Upstream) unanswered(ctx context.Context, ch *channel, r *modelruntime.Request, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if host, blocked := blockedHost(err); blocked {
		const kind, message = "ProviderBaseURLBlocked", "The provider endpoint resolves to a private or reserved network address that the server is not allowed to reach."
		return &modelruntime.Failure{Type: kind, Message: message, Detail: js.Obj(
			"error", js.Obj("hostname", host, "message", message), "errorType", kind, "provider", ch.name,
		)}
	}
	return r.ConnectionFailure(err)
}

// send repeats a request the way the vendor's library does. The answer it
// returns is the last one, good or bad.
func (u *Upstream) send(ctx context.Context, ch *channel, r *modelruntime.Request) (*http.Response, error) {
	if ch.watch != nil {
		ctx = context.WithValue(ctx, watchedKey{}, true)
	}
	client, rule, id := u.web.client(r.Client, ch.guarded), retry{r.Client, ch.retries, u.Now, u.random}, randomUUID()
	for tried := 1; ; tried++ {
		if ch.aws != nil {
			if err := r.SignAWS(*ch.aws, u.Now()); err != nil {
				return nil, plain(err)
			}
		}
		next, err := httpRequest(ctx, r, u.Version)
		if err != nil {
			return nil, err
		}
		switch r.Client {
		case modelruntime.OpenAIClient, modelruntime.AnthropicClient:
			next.Header.Set("X-Stainless-Retry-Count", strconv.Itoa(tried-1))
		case modelruntime.AWSClient:
			next.Header.Set("Amz-Sdk-Invocation-Id", id)
			next.Header.Set("Amz-Sdk-Request", fmt.Sprintf("attempt=%d; max=%d", tried, rule.attempts()))
		}
		answer, err := u.web.do(ctx, client, r.Client, next)
		if _, blocked := blockedHost(err); blocked || ctx.Err() != nil {
			if answer != nil {
				_ = answer.Body.Close()
				err = ctx.Err()
			}
			return nil, err
		}
		wait, again := rule.next(tried, answer, err)
		if !again {
			return answer, err
		}
		if answer != nil {
			// Reading the rest lets the connection be used again.
			_, _ = io.CopyN(io.Discard, answer.Body, 64<<10)
			_ = answer.Body.Close()
		}
		if err := u.sleep(ctx, wait); err != nil {
			return nil, err
		}
	}
}

// plans is models.dev's list of the OpenCode Go plan. The TypeScript runtime
// asks once per process, and once in vain is enough too.
type plans struct {
	once  sync.Once
	known *js.Object
}

const modelsDevURL = "https://models.dev/api.json"

func (u *Upstream) planModels(ctx context.Context) *js.Object {
	u.plans.once.Do(func() {
		// Whoever asks first may stop. The others still need the answer.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, modelsDevURL, nil)
		if err != nil {
			return
		}
		answer, err := u.web.client(modelruntime.PlainClient, false).Do(request)
		if err != nil {
			u.Log.Warn("models.dev cannot be reached", "error", plain(err))
			return
		}
		defer func() { _ = answer.Body.Close() }()
		text, err := io.ReadAll(io.LimitReader(answer.Body, modelruntime.DownloadLimit))
		value, broken := js.Parse(string(text))
		if err != nil || broken != nil || answer.StatusCode != http.StatusOK {
			u.Log.Warn("models.dev gave no model list", "status", answer.StatusCode)
			return
		}
		u.plans.known = js.AsObject(js.AsObject(js.AsObject(value).Get("opencode-go")).Get("models"))
	})
	return u.plans.known
}
