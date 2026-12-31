package modelclient

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptrace"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"google.golang.org/protobuf/encoding/protojson"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const (
	// gatewayHeader marks an answer of the gateway itself.
	gatewayHeader = "Agent-Runtime-Gateway"
	// These name the channel of a request, and in an answer the one that gave it.
	routerHeader  = "Agent-Runtime-Router-Id"
	channelHeader = "Agent-Runtime-Channel-Id"
	// pricingHeader has the price the gateway charges this call by.
	pricingHeader = "Agent-Runtime-Pricing"
	// namesHeader lists other names of the model of a call. Errors use the one that
	// was selected instead. Without it they stay as they are.
	namesHeader = "Agent-Runtime-Model-Names"
	// interruptionHeader asks the gateway to end an answer that its vendor broke off
	// with a mark, and says in the answer that it would.
	interruptionHeader = "Agent-Runtime-Interruption"
	marked             = "marked"
	// autoModel is what the user selects to have the deployment choose a model. The
	// gateway names it instead of the one it chose.
	autoModel = "auto"
	// moves is how many other routes one call accepts. More means the two sides
	// do not agree on what a revision is.
	moves = 5
)

// interrupted ends an answer that a vendor broke off. No format of an answer has
// a NUL followed by this.
var interrupted = []byte("\x00agent-runtime-gateway:interrupted\x00")

// billed sends a request the deployment pays for through its model gateway.
func (u *Upstream) billed(ctx context.Context, request *engine.Request, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	if u.HostURL == "" {
		return nil, misfit("this server has no model gateway")
	}
	asked := request.Route
	key := strings.Join([]string{request.Turn, asked.GetProvider(), asked.GetModel(), asked.GetChannelId(), asked.GetRevision()}, "\x00")
	route, moved := u.moved.get(key)
	if !moved {
		route = asked
	}
	inline := false
	for left := moves; left > 0; {
		ch, err := u.prepare(ctx, request, route)
		if err != nil {
			return nil, err
		}
		ch.call.InlineImages = inline
		converted, err := u.convert(ctx, request, ch)
		if err != nil {
			return nil, err
		}
		next, err := u.gatewayRequest(ctx, request, route, converted)
		if err != nil {
			return nil, err
		}
		asks(request, converted)
		var sent atomic.Bool
		traced := httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{WroteHeaders: func() { sent.Store(true) }})
		began := time.Now()
		answer, err := u.web.do(traced, u.web.host, converted.Client, next)
		if err != nil {
			return nil, gone(ctx, sent.Load(), err)
		}
		kind := answer.Header.Get(gatewayHeader)
		if kind == "" {
			defer func() { _ = answer.Body.Close() }()
			if sent, away := nobodyThere(answer); away {
				return nil, gone(ctx, sent, errors.New(answer.Status))
			}
			body := &gatewayBody{ReadCloser: answer.Body}
			answer.Body = body
			options := u.reading(request, ch)
			options.Aliases = []string{autoModel, route.GetModel()}
			// The gateway goes on with the next channel by itself when the body suits it.
			if _, named := answer.Header[channelHeader]; named {
				options.Served = &modelruntime.Channel{RouterID: answer.Header.Get(routerHeader), ID: answer.Header.Get(channelHeader)}
			}
			// A refusal costs nothing, and says no price.
			if answer.StatusCode < http.StatusMultipleChoices {
				options.Price = u.charged(request, route, answer.Header)
			}
			completion, err := converted.Read(ctx, answer, options, emit)
			if err != nil && body.lost != nil && answer.Header.Get(interruptionHeader) == marked {
				return completion, gone(ctx, true, body.lost)
			}
			err = routed(completion, err, asked)
			return completion, renamed(err, request.Model, otherNames(request, route, answer.Header))
		}
		text, err := io.ReadAll(io.LimitReader(answer.Body, 16<<20))
		_ = answer.Body.Close()
		if err != nil {
			return nil, gone(ctx, true, err)
		}
		value, _ := js.Parse(string(text))
		said := js.AsObject(value)
		if kind != "route" {
			return nil, refusal(said, answer.StatusCode)
		}
		again := said.Get("inlineImages") == true
		if again && inline {
			return nil, misfit("the model gateway asked twice for the images of one request")
		}
		route, inline = &agentruntimev1.ModelRoute{}, again
		if err := protojson.Unmarshal(js.Stringify(said.Get("route")), route); err != nil || said.Get("route") == nil {
			return nil, misfit("the model gateway answered with a route this version does not know")
		}
		keepPrice(asked, route)
		if inline {
			// Only this call has an image that the vendor cannot download.
			u.imagesRefused(request, route, began)
			continue
		}
		left--
		u.moved.put(key, route, 1)
	}
	return nil, misfit("the model gateway named another route %d times", moves)
}

// routed is the error of an answer that a vendor began, as the router of the
// platform's own provider reports it.
func routed(completion *modelruntime.Completion, err error, route *agentruntimev1.ModelRoute) error {
	var failure *modelruntime.Failure
	if completion == nil || !errors.As(err, &failure) {
		return err
	}
	card, _ := js.Parse(route.GetCardJson())
	// Such a model thinks long before its image, which is what the user waits for.
	paints := js.AsObject(card).Get("imageOutput") == true
	return agentruntime.RoutedFailure(failure, completion.Seen(!paints))
}

// gone is the error of a request whose connection to the gateway failed. The
// next one reaches another instance of it.
func gone(ctx context.Context, sent bool, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var socket *net.OpError
	if errors.As(err, &socket) && socket.Err != nil {
		err = fmt.Errorf("%s %w", socket.Op, socket.Err) // Without our addresses.
	}
	return engine.GatewayGone(sent, plain(err))
}

// nobodyThere reports whether an answer is from what stands in front of the
// gateway, and whether the gateway may have had the request. An answer of a
// vendor names its channel.
func nobodyThere(answer *http.Response) (sent, away bool) {
	if _, named := answer.Header[channelHeader]; named {
		return false, false
	}
	switch answer.StatusCode {
	case http.StatusBadGateway, http.StatusGatewayTimeout:
		return true, true
	case http.StatusServiceUnavailable:
		return false, true
	}
	return false, false
}

// gatewayBody takes the mark off the end of an answer. A vendor that broke off
// reads the same as a connection that did.
type gatewayBody struct {
	io.ReadCloser
	// lost is set when the connection to the gateway failed.
	lost error
	// ready is to be passed on, and kept may be the beginning of the mark.
	buffer, ready, kept []byte
	last                error
}

func (b *gatewayBody) Read(p []byte) (int, error) {
	for len(b.ready) == 0 && b.last == nil {
		b.buffer = slices.Grow(append(b.buffer[:0], b.kept...), max(len(p), 1))
		size := len(b.buffer)
		n, err := b.ReadCloser.Read(b.buffer[size : size+max(len(p), 1)])
		all := b.buffer[:size+n]
		b.ready, b.kept, b.last = all, nil, err
		switch {
		case err == nil:
			at := len(all) - marksEnd(all)
			b.ready, b.kept = all[:at], bytes.Clone(all[at:])
		case errors.Is(err, io.EOF) && bytes.HasSuffix(all, interrupted):
			b.ready, b.last = all[:len(all)-len(interrupted)], io.ErrUnexpectedEOF
		case !errors.Is(err, io.EOF) && !errors.Is(err, errIdle):
			b.lost = err
		}
	}
	n := copy(p, b.ready)
	if b.ready = b.ready[n:]; len(b.ready) > 0 {
		return n, nil
	}
	return n, b.last
}

// marksEnd is how many bytes at the end of a text can begin the mark.
func marksEnd(text []byte) int {
	for n := min(len(interrupted), len(text)); n > 0; n-- {
		if bytes.HasPrefix(interrupted, text[len(text)-n:]) {
			return n
		}
	}
	return 0
}

// charged is the price the gateway charges a call by, nil to go by the route.
func (u *Upstream) charged(request *engine.Request, route *agentruntimev1.ModelRoute, header http.Header) *modelruntime.Price {
	said := route.PricingJson
	price := (*modelruntime.Price)(nil)
	values := header.Values(pricingHeader)
	if len(values) > 0 {
		said = &values[0]
		price = u.price(request, route, said)
	}
	switch {
	case said == nil:
		// The turn began, and its gateway runs, before either said a price.
		u.Log.Warn("the deployment did not say what a model call costs, the built-in price is recorded", about(request, route)...)
	case *said == "null":
		u.Log.Warn("the deployment has no price for a model, the cost of a call is not recorded", about(request, route)...)
	case len(values) == 0:
		u.Log.Warn("the model gateway did not say what it charges, the price of the route is recorded", about(request, route)...)
	}
	return price
}

// keepPrice gives a route the gateway chose the price of the one it replaces.
// Workers from before there was a price refuse a route with a field they do not
// know, so the gateway leaves it out.
func keepPrice(old, route *agentruntimev1.ModelRoute) {
	if route.PricingJson != nil || old.PricingJson == nil {
		return
	}
	said := "null"
	if route.GetModel() == old.GetModel() {
		said = old.GetPricingJson()
	}
	route.PricingJson = &said
}

// refusal is an error the deployment threw before it asked a vendor.
func refusal(said *js.Object, status int) error {
	kind := js.AsString(said.Get("errorType"))
	if number, ok := said.Get("errorType").(float64); ok {
		// Old kinds are the status of an answer.
		kind = js.String(number)
	}
	if kind == "" {
		kind = "AgentRuntimeError"
		said = js.Obj("error", js.Obj("message", "The model gateway refused the request without a reason"), "errorType", kind)
	}
	message := js.AsString(js.AsObject(said.Get("error")).Get("message"))
	if message == "" {
		message = kind
	}
	return &modelruntime.Failure{Type: kind, Message: message, Detail: said, Status: status}
}

func (u *Upstream) gatewayRequest(ctx context.Context, request *engine.Request, route *agentruntimev1.ModelRoute, r *modelruntime.Request) (*http.Request, error) {
	protocol := protocolOf(route.GetApiType(), r)
	if protocol == "" {
		return nil, misfit("requests of %s cannot go through a model gateway", route.GetApiType())
	}
	out, err := httpRequest(ctx, r, u.Version)
	if err != nil {
		return nil, err
	}
	target, err := http.NewRequest(out.Method, strings.TrimSuffix(u.HostURL, "/")+"/internal/llm/"+protocol, nil)
	if err != nil {
		return nil, plain(err)
	}
	out.URL, out.Host = target.URL, target.Host
	for _, name := range credentials {
		out.Header.Del(name)
	}
	messages, _ := js.AsArray(request.Payload.Get("messages"))
	tools, _ := js.AsArray(request.Payload.Get("tools"))
	tokens, _ := agentruntime.RequestTokens(messages, tools).Get("total").(float64)
	scope := request.Start.GetScope()
	trigger := scope.GetTrigger()
	if request.Summary {
		trigger = "context_compression"
	}
	if scope.GetVisitor() != nil {
		trigger = "agent_share"
	}
	authorization := ""
	if u.ServiceToken != "" {
		authorization = "Bearer " + u.ServiceToken
	}
	for name, value := range map[string]string{
		"Authorization": authorization, "Agent-Runtime-Turn-Id": request.Turn, "Agent-Runtime-Llm-Call-Id": request.LLMCall,
		"Agent-Runtime-Step": strconv.Itoa(request.Step), "Agent-Runtime-Trigger": trigger, "Agent-Runtime-Estimated-Input-Tokens": strconv.Itoa(int(math.Ceil(tokens))),
		"Agent-Runtime-Route-Revision": route.GetRevision(), routerHeader: route.GetRouterId(), channelHeader: route.GetChannelId(),
		"Agent-Runtime-Model": route.GetModel(), "Agent-Runtime-Upstream-Url": r.URL, interruptionHeader: marked,
	} {
		if value != "" {
			out.Header.Set(name, value)
		}
	}
	return out, nil
}

// protocolOf names the format of a request, "" when a gateway has none for it.
func protocolOf(apiType string, r *modelruntime.Request) string {
	switch r.Client {
	case modelruntime.GoogleClient:
		return "generate-content"
	case modelruntime.AWSClient:
		return "bedrock-invoke"
	}
	path, _, _ := strings.Cut(r.URL, "?")
	for suffix, name := range map[string]string{
		"/messages": "messages", "/chat/completions": "chat-completions", "/responses": "responses", "/api/chat": "ollama-chat",
	} {
		if strings.HasSuffix(path, suffix) {
			return name
		}
	}
	if apiType == "cloudflare" {
		return "cloudflare-run"
	}
	return ""
}
