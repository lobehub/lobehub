// Package modelruntime turns one model call into the exact HTTP request LobeHub's
// TypeScript runtime sends for it. It does no I/O: images, environment
// variables and model facts are inputs, so production and the offline
// comparison run the same code.
package modelruntime

import (
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelbank"
)

// Call is one model call before conversion, captured where the TypeScript
// runtime enters ModelRuntime.chat.
type Call struct {
	// Payload is the ChatStreamPayload, tool activation plan included.
	Payload *js.Object
	Options Options
	Route   Route
	// Env looks up an environment variable that changes a request: nil when it is
	// unset. known is false when a recorded input does not say, which makes the
	// variable a missing input.
	Env     func(name string) (value *string, known bool)
	Assets  Assets
	Catalog *modelbank.Catalog
	// ModelsDev is models.dev's list of the OpenCode Go plan by model id. Without
	// it the plan's router uses what LobeHub has built in, as when it cannot be read.
	ModelsDev *js.Object
	// Version is LobeHub's own version, part of the user-agent.
	Version string
	// InlineImages puts the images into the request of an OpenAI-compatible
	// vendor, which gets their addresses otherwise. It is for the second try after
	// a Failure with ImagesRefused.
	InlineImages bool
}

// Options are the call options that reach the request.
type Options struct {
	User string
	// TopicID and TaskID name the conversation for the OpenCode Go plan.
	TopicID, TaskID string
	// SessionID stands for the random id a runtime makes when nothing names the
	// session: the OpenCode Go plan and ChatGPT.
	SessionID string
	// ToolActivationContext is what the TypeScript option getToolActivationContext resolves to.
	ToolActivationContext *js.Object
}

// RuntimeOf is the id of the TypeScript runtime that serves a channel. The
// provider that sells models itself keeps its own, whatever api type a channel
// of it has.
func RuntimeOf(provider, apiType string) string {
	switch {
	case provider == "lobehub":
		return provider
	case apiType == "azureopenai":
		return "azure"
	case apiType == "azure":
		return "azureai"
	}
	return apiType
}

// Route is the selected upstream channel.
type Route struct {
	Provider string
	APIType  string
	// RouterID and ChannelID identify where opaque model state came from.
	RouterID, ChannelID string
	// Options are the channel options that change a request: baseURL, sdkType,
	// modelIdMapping, defaultHeaders, toolResultAnchoring and the like.
	Options *js.Object
	// APIKey authenticates the request. Offline runs use a fake one.
	APIKey string
	// AccountToken is the GitHub token behind Copilot's bearer token. Model state
	// belongs to that account.
	AccountToken string
	// Rewrites are applied to the finished body, see Rewrites.
	Rewrites Rewrites
	// Price is what a call costs. Without one the built-in list says it.
	Price *Price
}

// Price is what a model costs, as somebody who knows said.
type Price struct {
	// Card has the pricing of a model card, nil for a model without a price. The
	// usage of such a model says no cost.
	Card *js.Object
}

// Header is one request header.
type Header struct{ Name, Value string }

// Request is what goes upstream.
type Request struct {
	Method  string
	URL     string
	Headers []Header
	Body    []byte
	// Client is the library the TypeScript runtime sends this request with. It
	// decides about retries and time limits.
	Client Client

	reading *reading
}

// Client is a vendor's own HTTP client library.
type Client int

// PlainClient is fetch, or a library that adds nothing to it.
const (
	PlainClient Client = iota
	OpenAIClient
	AnthropicClient
	GoogleClient
	AWSClient
	AzureClient
	HuggingFaceClient
)

// Header returns the value of a header, matched without letter case.
func (r *Request) Header(name string) string {
	for _, h := range r.Headers {
		if strings.EqualFold(h.Name, name) {
			return h.Value
		}
	}
	return ""
}

// MissingError lists inputs the conversion needs and did not get. Guessing a
// default would make the result look verified when it is not.
type MissingError struct{ Inputs []string }

func (e *MissingError) Error() string { return "missing input: " + strings.Join(e.Inputs, ", ") }

// UnsupportedError marks a route that has not been ported yet.
type UnsupportedError struct{ What string }

func (e *UnsupportedError) Error() string { return "not supported yet: " + e.What }

// RefusedError is a call the TypeScript runtime also refuses before it sends anything.
type RefusedError struct {
	// Type is the LobeHub error type, for example ExceededContextWindow.
	Type    string
	Message string
}

func (e *RefusedError) Error() string { return e.Type + ": " + e.Message }

// conversion carries one call through the port of the TypeScript code.
type conversion struct {
	*Call
	missing []string
	// base is the address of a runtime without a router, for its signatures.
	base string
	// nested marks a vendor that picks its protocol with a router of its own.
	// The inner router has no channel id, so no stored signature matches.
	nested bool
	// key is the API key in use.
	key string
	// requestHeaders win over any other.
	requestHeaders *js.Object
}

func (c *conversion) lack(format string, args ...any) {
	if input := fmt.Sprintf(format, args...); !c.lacks(input) {
		c.missing = append(c.missing, input)
	}
}

func (c *conversion) lacks(input string) bool { return slices.Contains(c.missing, input) }

func (c *conversion) env(name string) (string, bool) {
	var value *string
	known := false
	if c.Env != nil {
		value, known = c.Env(name)
	}
	if !known {
		c.lack("env.%s", name)
	}
	if value == nil {
		return "", false
	}
	return *value, true
}

func (c *conversion) option(name string) any { return c.Route.Options.Get(name) }

// mappedModel is resolveMappedModelId.
func (c *conversion) mappedModel(model string) string {
	if mapped, ok := js.AsObject(c.option("modelIdMapping")).Get(model).(string); ok {
		return mapped
	}
	return model
}

// Convert builds the request for one call.
func Convert(call *Call) (*Request, error) {
	c := &conversion{Call: call}
	request, err := c.convert()
	if len(c.missing) > 0 {
		return nil, &MissingError{Inputs: c.missing}
	}
	if err != nil {
		return nil, err
	}
	request.URL = sentAddress(request.URL)
	return request, nil
}

// sentAddress is an address as fetch asks for it: the host in lower case, and
// no port that the scheme implies.
func sentAddress(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return address
	}
	host := strings.TrimSuffix(strings.ToLower(u.Host), ":")
	if implied := map[string]string{"http": ":80", "https": ":443"}[u.Scheme]; implied != "" {
		host = strings.TrimSuffix(host, implied)
	}
	if host == u.Host {
		return address
	}
	u.Host = host
	return u.String()
}

func (c *conversion) convert() (*Request, error) {
	if c.Payload == nil {
		return nil, errors.New("the call has no payload")
	}
	payload, plan := detachActivationPlan(c.Payload)
	if c.Route.Provider == "lobehub" {
		if err := routeAudio(c.Route.APIType, payload); err != nil {
			return nil, err
		}
	}
	return c.dispatch(payload, plan)
}

func (c *conversion) dispatch(payload, plan *js.Object) (*Request, error) {
	switch c.Route.APIType {
	case "anthropic":
		return c.anthropicMessages(anthropicRuntime, payload, plan)
	case "openai":
		return c.openAI(openAI, payload, plan)
	case "azureopenai":
		return c.azureOpenAI(payload, plan)
	case "deepseek":
		return c.dualProtocol("deepseek", deepSeekOpenAI, deepSeekAnthropic, true, payload, plan)
	case "moonshot":
		return c.dualProtocol("moonshot", moonshotOpenAI, moonshotAnthropic, false, payload, plan)
	case "minimax":
		return c.dualProtocol("minimax", miniMaxOpenAI, miniMaxAnthropic, false, payload, plan)
	case "zhipu":
		return c.openAI(zhipu, payload, plan)
	case "qwen":
		return c.openAI(qwen, payload, plan)
	case "xai":
		return c.openAI(xai, payload, plan)
	case "meta":
		return c.openAI(meta, payload, plan)
	case "volcengine":
		return c.openAI(volcengine, payload, plan)
	case "xiaomimimo":
		return c.openAI(xiaomi, payload, plan)
	case "google":
		return c.generateContent(false, payload)
	case "vertexai":
		return c.generateContent(true, payload)
	case "azure":
		return c.azureAI(payload)
	case "bedrock":
		return c.bedrock(payload)
	case "cloudflare":
		return c.cloudflare(payload)
	case "chatgpt":
		return c.chatGPT(payload, plan)
	case "githubcopilot":
		return c.copilot(payload)
	case "ollama":
		return c.ollama(payload)
	case "huggingface":
		return c.openAI(openAIRuntime{custom: c.huggingFaceRequest}, payload, plan)
	case "kimicodingplan":
		return c.anthropicMessages(kimiPlan, payload, plan)
	}
	if withoutChat[c.Route.APIType] {
		return nil, &RefusedError{Type: "ProviderBizError", Message: "Chat is not supported by this provider"}
	}
	if route := vendorRouters[c.Route.APIType]; route != nil {
		return route(c, payload, plan)
	}
	if runtime, ok := compatible[c.Route.APIType]; ok {
		request, err := c.openAI(runtime, payload, plan)
		var refused *RefusedError
		if runtime.refuse != nil && errors.As(err, &refused) && refused.Type == "AgentRuntimeError" {
			// The vendor's own error mapping sees this error too.
			failure := runtime.refuse(&reading{provider: c.Route.Provider}, &ModelError{Name: "Error", Message: refused.Message})
			refused.Type = failure.Type
		}
		return request, err
	}
	return nil, &UnsupportedError{What: "api type " + c.Route.APIType}
}

// routeAudio is the router's check that a channel takes raw audio.
func routeAudio(apiType string, payload *js.Object) error {
	switch apiType {
	case "google", "openai", "vertexai", "xiaomimimo":
		return nil
	}
	if !hasAudio(payload) {
		return nil
	}
	return &RefusedError{Type: "TypeError", Message: "No provider route supports raw audio input for model " + js.AsString(payload.Get("model"))}
}

// detachActivationPlan takes the tool activation plan off the messages, as
// ModelRuntime.chat does before any vendor code sees them.
func detachActivationPlan(payload *js.Object) (*js.Object, *js.Object) {
	messages, _ := js.AsArray(payload.Get("messages"))
	var plan *js.Object
	for _, message := range messages {
		if p := js.AsObject(js.AsObject(message).Get("toolActivationPlan")); p != nil {
			plan = p
			break
		}
	}
	if plan == nil {
		return payload, nil
	}
	return payload.With("messages", mapObjects(messages, func(message *js.Object) *js.Object {
		if !js.Truthy(message.Get("toolActivationPlan")) {
			return message
		}
		return message.Without("toolActivationPlan")
	})), plan
}

func mapObjects(items []any, f func(*js.Object) *js.Object) []any {
	out := make([]any, len(items))
	for i, item := range items {
		if o := js.AsObject(item); o != nil {
			out[i] = f(o)
		} else {
			out[i] = item
		}
	}
	return out
}

// headerSet joins headers like the fetch Headers class: names ignore letter
// case and a later value replaces an earlier one.
type headerSet []Header

func (h *headerSet) set(name, value string) {
	// Headers takes the space around a value away.
	value = strings.Trim(value, "\t\n\r ")
	for i := range *h {
		if strings.EqualFold((*h)[i].Name, name) {
			(*h)[i].Value = value
			return
		}
	}
	*h = append(*h, Header{strings.ToLower(name), value})
}

func (h headerSet) get(name string) string { return (&Request{Headers: h}).Header(name) }

func (h *headerSet) setAll(headers *js.Object) {
	for name, value := range headers.All() {
		if s, ok := value.(string); ok {
			h.set(name, s)
		}
	}
}

// price is what a call of the model costs.
func (c *conversion) price(provider, model string) *Price {
	if c.Route.Price != nil {
		return c.Route.Price
	}
	return &Price{Card: c.catalog().Pricing(provider, model)}
}

func (c *conversion) catalog() *modelbank.Catalog {
	if c.Catalog != nil {
		return c.Catalog
	}
	return modelbank.DefaultCatalog()
}
