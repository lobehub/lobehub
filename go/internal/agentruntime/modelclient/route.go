package modelclient

import (
	"context"
	"crypto/rand"
	"fmt"
	"math/big"
	"net/url"
	"regexp"
	"strings"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// channel is one route made ready to be called.
type channel struct {
	call  modelruntime.Call
	route *agentruntimev1.ModelRoute
	// name is the provider the user chose, for errors.
	name string
	// guarded is set when the user typed the address. All requests of the channel are
	// then guarded, whatever host the vendor's runtime makes of it.
	guarded bool
	aws     *modelruntime.AWSCredentials
	copilot *modelruntime.CopilotTokens
	// retries is how often the vendor's library may repeat a request, negative
	// for its own default.
	retries int
	// watch ends the call when the provider stops answering. Nil for the
	// deployment's own models: their gateway times every channel itself.
	watch *watch
}

// prepare builds the call for a route.
func (u *Upstream) prepare(ctx context.Context, request *engine.Request, route *agentruntimev1.ModelRoute) (*channel, error) {
	options, err := parseObject(route.GetOptionsJson(), "options_json")
	if err != nil {
		return nil, err
	}
	rewrites, err := parseRewrites(route.GetRewritesJson())
	if err != nil {
		return nil, err
	}
	api := route.GetApiType()
	payload := request.Payload
	if own := request.Route.GetModel(); route.GetModel() != "" && route.GetModel() != own && payload.Get("model") == own {
		payload = payload.With("model", route.GetModel())
	}
	scope := request.Start.GetScope()
	ch := &channel{route: route, name: route.GetProvider(), retries: -1, call: modelruntime.Call{
		Payload: payload,
		Options: modelruntime.Options{
			User: scope.GetUserId(), TopicID: scope.GetTopicId(), SessionID: randomUUID(), ToolActivationContext: request.Activations,
		},
		Route: modelruntime.Route{
			Provider: modelruntime.RuntimeOf(route.GetProvider(), api), APIType: api, RouterID: route.GetRouterId(), ChannelID: route.GetChannelId(),
			Options: options, Rewrites: rewrites, Price: u.price(request, route, route.PricingJson),
		},
		Env:     u.environment,
		Catalog: u.Catalog,
		Version: u.Version,
	}}
	// The runtime for Copilot does not know the option.
	if most, ok := options.Get("maxRetries").(float64); ok && api != "githubcopilot" {
		ch.retries = int(most)
	}
	if api == "opencodecodingplan" {
		ch.call.ModelsDev = u.planModels(ctx)
	}
	if route.GetBilled() {
		// The gateway puts the real key in.
		ch.call.Route.APIKey, ch.call.Route.AccountToken = "gateway", "gateway"
		return ch, nil
	}
	return ch, u.authorize(ctx, ch, route.GetCredential())
}

// price reads what the deployment says a call costs, nil when it says nothing.
// What it cannot say is not looked up in the built-in list: a cost that is
// missing gets noticed, one that is a little wrong does not.
func (u *Upstream) price(request *engine.Request, route *agentruntimev1.ModelRoute, said *string) *modelruntime.Price {
	if said == nil {
		return nil
	}
	value, err := js.Parse(*said)
	card := js.AsObject(value)
	if card == nil && (err != nil || value != nil) {
		u.Log.Warn("the price of a model call cannot be read, its cost is not recorded", about(request, route)...)
	}
	return &modelruntime.Price{Card: card}
}

// about names a call and its model in the log.
func about(request *engine.Request, route *agentruntimev1.ModelRoute) []any {
	return []any{observe.OperationID, request.Turn, "llmCall", request.LLMCall, "provider", route.GetProvider(), "model", route.GetModel()}
}

func (u *Upstream) environment(name string) (*string, bool) {
	if value, set := u.Env(name); set {
		return &value, true
	}
	return nil, true
}

var vertexRegion = regexp.MustCompile(`^[a-z0-9-]+$`)

// authorize adds the credential to a channel, the way initModelRuntimeFromDB does.
func (u *Upstream) authorize(ctx context.Context, ch *channel, credential *agentruntimev1.Credential) error {
	call := &ch.call.Route
	if row := credential.GetProviderRowId(); row != "" {
		tokens, err := u.connected(ctx, ch, row)
		if err != nil {
			return err
		}
		call.APIKey = tokens.access
		if tokens.account != "" {
			call.Options = call.Options.With("chatgptAccountId", tokens.account)
		}
		return nil
	}
	fields := js.Obj()
	if sealed := credential.GetSealed(); len(sealed) > 0 {
		if opened, err := u.vault.open(string(sealed)); err == nil {
			fields = opened
		} else {
			// The TypeScript server goes on without a key too, which the vendor's
			// own check then reports.
			u.Log.Error("a provider credential was not used", "provider", ch.name, "error", err)
		}
	}
	text := func(name string) string { return js.AsString(fields.Get(name)) }
	if typed := text("baseURL"); typed != "" {
		base, err := typedAddress(typed)
		if err != nil {
			return err
		}
		call.Options, ch.guarded = call.Options.With("baseURL", base), true
	}
	if typed := text("baseURLOrAccountID"); typed != "" {
		base := js.Trim(typed)
		// The id of an account is used at Cloudflare itself.
		if base == "" || modelruntime.IsCloudflareAddress(base) {
			var err error
			if base, err = typedAddress(typed); err != nil {
				return err
			}
			ch.guarded = true
		}
		call.Options = call.Options.With("baseURLOrAccountID", base)
	}
	switch call.APIType {
	case "bedrock":
		call.APIKey = u.pick(text("apiKey"))
		if call.APIKey != "" {
			return nil
		}
		ch.aws = &modelruntime.AWSCredentials{
			AccessKeyID: text("awsAccessKeyId"), SecretAccessKey: text("awsSecretAccessKey"), SessionToken: text("awsSessionToken"),
		}
		if ch.aws.AccessKeyID == "" || ch.aws.SecretAccessKey == "" {
			return &modelruntime.RefusedError{Type: "InvalidBedrockCredentials", Message: "InvalidBedrockCredentials"}
		}
	case "githubcopilot":
		return u.authorizeCopilot(ch, fields)
	case "vertexai":
		return u.authorizeVertex(ctx, ch, text("apiKey"))
	case "ollama":
		// Its client sends no key.
	case "azure":
		// The only runtime that does not choose among several keys.
		call.APIKey = text("apiKey")
	default:
		call.APIKey = u.pick(text("apiKey"))
	}
	return nil
}

// lineBreaks are what a URL parser of the web leaves out anywhere in an address.
var lineBreaks = strings.NewReplacer("\t", "", "\n", "", "\r", "")

// typedAddress cleans an address a user typed, once: what it returns is checked and
// called. White space alone is still an address, and an invalid one.
func typedAddress(typed string) (string, error) {
	base := lineBreaks.Replace(js.Trim(typed))
	address, err := url.Parse(base)
	if err != nil || address.Scheme != "http" && address.Scheme != "https" || address.Host == "" {
		return "", &modelruntime.RefusedError{Type: "400", Message: "Invalid provider baseURL"}
	}
	return base, nil
}

// pick chooses one of several keys separated by commas.
func (u *Upstream) pick(keys string) string {
	var usable []string
	for _, key := range strings.Split(keys, ",") {
		if js.Trim(key) != "" {
			usable = append(usable, key)
		}
	}
	if len(usable) < 2 {
		return strings.Join(usable, "")
	}
	switch mode, set := u.Env("API_KEY_SELECT_MODE"); {
	case !set || mode == "random":
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(usable))))
		return usable[n.Int64()]
	case mode == "turn":
		counter := u.turns.getOr(digest(keys), func() *counter { return &counter{} })
		return usable[counter.next()%len(usable)]
	}
	return usable[0]
}

// misfit is a route this version cannot follow. The turn ends with it, because
// another worker would say the same.
func misfit(format string, args ...any) error {
	return &modelruntime.RefusedError{Type: "AgentRuntimeError", Message: fmt.Sprintf(format, args...)}
}

func parseObject(text, what string) (*js.Object, error) {
	if text == "" {
		return js.Obj(), nil
	}
	value, err := js.Parse(text)
	object := js.AsObject(value)
	if err != nil || object == nil {
		return nil, misfit("the route's %s is not an object", what)
	}
	return object, nil
}

func parseRewrites(text string) (modelruntime.Rewrites, error) {
	var out modelruntime.Rewrites
	record, err := parseObject(text, "rewrites_json")
	if err != nil {
		return out, err
	}
	for kind, value := range record.All() {
		switch kind {
		case "metadataUserId":
			id, ok := value.(string)
			if !ok && value != nil {
				return out, misfit("the route's metadataUserId is neither text nor null")
			}
			out.MetadataUserID = &id
		case "bodyDefaults":
			list, ok := js.AsArray(value)
			if !ok {
				return out, misfit("the route's bodyDefaults is not a list")
			}
			for _, item := range list {
				entry := js.AsObject(item)
				next := modelruntime.BodyDefault{
					Path: js.AsString(entry.Get("path")), Key: js.AsString(entry.Get("key")), Value: js.AsObject(entry.Get("value")),
				}
				if next.Path == "" || next.Key == "" || next.Value == nil || entry.Len() != 3 {
					return out, misfit("an entry of the route's bodyDefaults needs path, key and value")
				}
				out.BodyDefaults = append(out.BodyDefaults, next)
			}
		default:
			// Leaving one out would send a request the deployment did not mean.
			return out, misfit("this version does not know the route rewrite %q", kind)
		}
	}
	return out, nil
}

func randomUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
