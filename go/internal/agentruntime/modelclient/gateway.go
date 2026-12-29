package modelclient

import (
	"context"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"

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
	// moves is how many other routes one call accepts. More means the two sides
	// do not agree on what a revision is.
	moves = 5
)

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
		answer, err := u.web.do(ctx, u.web.host, converted.Client, next)
		if err != nil {
			return nil, u.unanswered(ctx, ch, converted, err)
		}
		kind := answer.Header.Get(gatewayHeader)
		if kind == "" {
			defer func() { _ = answer.Body.Close() }()
			options := u.reading(request, ch)
			// The gateway goes on with the next channel by itself when the body suits it.
			if _, named := answer.Header[channelHeader]; named {
				options.Served = &modelruntime.Channel{RouterID: answer.Header.Get(routerHeader), ID: answer.Header.Get(channelHeader)}
			}
			return converted.Read(ctx, answer, options, emit)
		}
		text, err := io.ReadAll(io.LimitReader(answer.Body, 16<<20))
		_ = answer.Body.Close()
		if err != nil {
			return nil, u.unanswered(ctx, ch, converted, plain(err))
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
		if inline {
			// Only this call has an image that the vendor cannot download.
			continue
		}
		left--
		u.moved.put(key, route, 1)
	}
	return nil, misfit("the model gateway named another route %d times", moves)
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
		"Agent-Runtime-Model": route.GetModel(), "Agent-Runtime-Upstream-Url": r.URL,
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
