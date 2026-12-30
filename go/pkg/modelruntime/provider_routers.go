package modelruntime

import (
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of the gateways that pick a vendor's runtime by model with a router of
// their own: providers/{aihubmix,newapi,zenmux,lobebase,opencodeZen,opencodeCodingPlan}.

type vendorRouter func(c *conversion, payload, plan *js.Object) (*Request, error)

var vendorRouters map[string]vendorRouter

func init() {
	// Filled here because the routes lead back into Convert.
	vendorRouters = map[string]vendorRouter{
		"aihubmix": routeAiHubMix, "lobebase": routeLobeBase, "newapi": routeNewAPI,
		"opencodecodingplan": routeOpenCodePlan, "opencodezen": routeOpenCodeZen, "zenmux": routeZenMux,
	}
}

// modelOwners is MODEL_OWNER_DETECTION_CONFIG.
var modelOwners = []struct {
	name     string
	keywords []string
}{
	{"anthropic", []string{"claude"}},
	{"comfyui", []string{"comfyui/"}},
	{"deepseek", []string{"deepseek"}},
	{"google", []string{"gemini", "imagen", "gemma"}},
	{"inclusionai", []string{"ling-", "ming-", "ring-"}},
	{"internlm", []string{"internvl", "internlm", "intern-"}},
	{"llama", []string{"llama", "llava"}},
	{"longcat", []string{"longcat"}},
	{"minimax", []string{"minimax"}},
	{"mistral", []string{"mistral", "ministral", "magistral", "pixtral"}},
	{"moonshot", []string{"moonshot", "kimi"}},
	{"openai", []string{"o1", "o3", "o4", "gpt-"}},
	{"qwen", []string{"qwen", "qwq", "qvq"}},
	{"v0", []string{"v0"}},
	{"volcengine", []string{"doubao"}},
	{"wenxin", []string{"ernie", "qianfan"}},
	{"xai", []string{"grok"}},
	{"xiaomimimo", []string{"mimo-"}},
	{"zeroone", []string{"yi-"}},
	{"zhipu", []string{"glm"}},
}

// modelOwner is detectModelProvider.
func modelOwner(model string) string {
	model = strings.ToLower(model)
	for _, owner := range modelOwners {
		if matchesAny(model, owner.keywords) {
			return owner.name
		}
	}
	return "openai"
}

// routeOwner is the vendor whose runtime serves the model, "" for the fallback.
// Of the vendors in known, only models on LobeHub's list are routed.
func (c *conversion) routeOwner(payload *js.Object, known, open []string) string {
	model := js.AsString(payload.Get("model"))
	owner := modelOwner(model)
	if slices.Contains(open, owner) || slices.Contains(known, owner) && c.catalog().Lists(model) {
		return owner
	}
	return ""
}

// forward calls the runtime of another vendor with the channel's own options.
func (c *conversion) forward(apiType string, payload, plan *js.Object, options ...any) (*Request, error) {
	c.nested = true
	if err := routeAudio(apiType, payload); err != nil {
		return nil, err
	}
	c.Call = &Call{
		Payload: c.Payload, Options: c.Options, Route: c.Route, Env: c.Env, Assets: c.Assets, Catalog: c.Catalog,
		Version: c.Version, ModelsDev: c.ModelsDev,
	}
	c.Route.APIType = apiType
	c.Route.Options = c.Route.Options.With(options...)
	return c.dispatch(payload, plan)
}

// forwardOpenAI also sends GPT and o-series models to the Responses API.
func (c *conversion) forwardOpenAI(payload, plan *js.Object, base string) (*Request, error) {
	c.nested = true
	runtime := openAI
	runtime.useResponsesModels, runtime.alsoResponses = responsesOnlyModels, gptOrO
	c.Route.Options = c.Route.Options.Without("chatCompletion").Set("baseURL", base)
	return c.openAI(runtime, payload, plan)
}

var (
	gptOrO         = regexp.MustCompile(`gpt-\d(?:$|\D)|^o\d`)
	versionSuffix  = regexp.MustCompile(`/v\d+[a-z]*/?$`)
	versionPath    = regexp.MustCompile(`/v\d+[a-z]*$`)
	firstVersion   = regexp.MustCompile(`/v1$`)
	apiSuffix      = regexp.MustCompile(`/api/?$`)
	trailingSlash  = regexp.MustCompile(`/+$`)
	repeatedSlash  = regexp.MustCompile(`/+$`)
	schemeAndSlash = regexp.MustCompile(`^([^/:]+):/*`)
)

func (c *conversion) routerBase() string { return js.Trim(js.AsString(c.option("baseURL"))) }

// joinURL is url-join for an address and one path.
func joinURL(base, path string) string {
	parts := []string{}
	if base = schemeAndSlash.ReplaceAllString(base, "${1}://"); base != "" {
		parts = append(parts, trailingSlash.ReplaceAllString(base, ""))
		path = strings.TrimLeft(path, "/")
	}
	if path != "" {
		parts = append(parts, repeatedSlash.ReplaceAllString(path, "/"))
	}
	joined := strings.Join(parts, "/")
	first, rest, found := strings.Cut(joined, "?")
	if !found {
		return first
	}
	return strings.TrimSuffix(first, "/") + "?" + strings.ReplaceAll(rest, "?", "&")
}

// gatewayHeaders are sent unless the channel sets headers of its own.
func (c *conversion) gatewayHeaders(headers *js.Object) {
	if !c.Route.Options.Has("defaultHeaders") {
		c.Route.Options = c.Route.Options.With("defaultHeaders", headers)
	}
}

func routeAiHubMix(c *conversion, payload, plan *js.Object) (*Request, error) {
	base := stripPath(c.routerBase(), versionSuffix)
	if base == "" {
		base = "https://aihubmix.com"
	}
	c.gatewayHeaders(js.Obj("APP-Code", "LobeHub"))
	switch owner := c.routeOwner(payload, []string{"anthropic", "google", "xai"}, []string{"deepseek"}); owner {
	case "anthropic":
		return c.forward(owner, payload, plan, "baseURL", base)
	case "google":
		return c.forward(owner, payload, plan, "baseURL", joinURL(base, "/gemini"))
	case "xai", "deepseek":
		return c.forward(owner, payload, plan, "baseURL", joinURL(base, "/v1"))
	}
	return c.forwardOpenAI(payload, plan, joinURL(base, "/v1"))
}

func routeNewAPI(c *conversion, payload, plan *js.Object) (*Request, error) {
	base := stripPath(c.routerBase(), versionSuffix)
	c.gatewayHeaders(js.Obj("X-Client", "LobeHub"))
	switch owner := c.routeOwner(payload, []string{"anthropic", "google", "xai"}, []string{"deepseek"}); owner {
	case "anthropic", "google":
		return c.forward(owner, payload, plan, "baseURL", base)
	case "xai":
		return c.forward(owner, payload, plan, "baseURL", joinURL(base, "/v1"))
	case "deepseek":
		return c.forward(owner, payload, plan, "baseURL", joinURL(base, "/v1"), "sdkType", "openai")
	}
	return c.forwardOpenAI(payload, plan, joinURL(base, "/v1"))
}

func routeZenMux(c *conversion, payload, plan *js.Object) (*Request, error) {
	base := c.routerBase()
	if base == "" {
		base = "https://zenmux.ai"
	}
	base = stripPath(stripPath(base, versionSuffix), apiSuffix)
	switch owner := c.routeOwner(payload, []string{"anthropic", "google"}, nil); owner {
	case "anthropic":
		return c.forward(owner, payload, plan, "baseURL", joinURL(base, "/api/anthropic"))
	case "google":
		return c.forward(owner, payload, plan, "baseURL", joinURL(base, "/api/vertex-ai"))
	}
	return c.forward("openai", payload, plan, "baseURL", joinURL(base, "/api/v1"))
}

func routeLobeBase(c *conversion, payload, plan *js.Object) (*Request, error) {
	base := stripPath(stripPath(c.routerBase(), trailingSlash), versionPath)
	if base == "" {
		base = "https://api.lobebase.com"
	}
	owner := c.routeOwner(payload, nil, []string{
		"anthropic", "google", "deepseek", "xai", "zhipu", "moonshot", "qwen", "xiaomimimo", "minimax",
	})
	switch owner {
	case "":
		return c.forwardOpenAI(payload, plan, joinURL(base, "/v1"))
	case "anthropic", "google":
		return c.forward(owner, payload, plan, "baseURL", base)
	}
	return c.forward(owner, payload, plan, "baseURL", joinURL(base, "/v1"))
}

func routeOpenCodeZen(c *conversion, payload, plan *js.Object) (*Request, error) {
	base := c.routerBase()
	if base == "" {
		base = "https://opencode.ai/zen/v1"
	}
	switch owner := c.routeOwner(payload, []string{"anthropic", "openai"}, []string{"deepseek"}); owner {
	case "anthropic":
		return c.forward(owner, payload, plan, "baseURL", stripPath(base, firstVersion))
	case "openai":
		return c.forwardOpenAI(payload, plan, base)
	case "deepseek":
		return c.forward(owner, payload, plan, "baseURL", base, "sdkType", "openai")
	}
	return c.forward("openai", payload, plan, "baseURL", base)
}

// openCodeModels is what the plan's router knows about its models: models.dev
// when it could be read, else what the TypeScript code has built in.
type openCodeModels struct {
	anthropic                 func(model string) bool
	responses                 []string
	interleaved, builtinReply []string
}

func (c *conversion) openCodeModels() openCodeModels {
	known := openCodeModels{
		anthropic: func(model string) bool {
			return c.catalog().Find("opencodecodingplan", model) != nil &&
				(strings.HasPrefix(model, "minimax") || strings.HasPrefix(model, "qwen"))
		},
		responses: []string{"muse-spark-1.2-contributor", "muse-spark-1.3-contributor"},
		interleaved: []string{
			"deepseek-v4-flash", "deepseek-v4-pro", "glm-5", "glm-5.1", "kimi-k2.5", "kimi-k2.6", "mimo-v2-omni",
			"mimo-v2-pro", "mimo-v2.5", "mimo-v2.5-pro",
		},
	}
	if c.ModelsDev.Len() == 0 {
		return known
	}
	var anthropic, responses, interleaved []string
	for _, value := range c.ModelsDev.All() {
		model := js.AsObject(value)
		id := js.AsString(model.Get("id"))
		switch js.AsObject(model.Get("provider")).Get("npm") {
		case "@ai-sdk/anthropic":
			anthropic = append(anthropic, id)
		case "@ai-sdk/openai":
			responses = append(responses, id)
		}
		if js.Truthy(js.AsObject(model.Get("interleaved")).Get("field")) {
			interleaved = append(interleaved, id)
		}
	}
	known.anthropic = func(model string) bool { return slices.Contains(anthropic, model) }
	if len(responses) > 0 {
		known.responses = responses
	}
	if len(interleaved) > 0 {
		known.interleaved = interleaved
	}
	return known
}

func routeOpenCodePlan(c *conversion, payload, plan *js.Object) (*Request, error) {
	session := c.Options.TopicID
	if session == "" {
		session = c.Options.TaskID
	}
	if session == "" {
		session = c.randomID()
	}
	c.requestHeaders = js.Obj("User-Agent", "lobehub", "x-opencode-client", "lobehub", "x-opencode-session", session)
	base := c.routerBase()
	if base == "" {
		base = "https://opencode.ai/zen/go/v1"
	}
	models := c.openCodeModels()
	model := js.AsString(payload.Get("model"))
	if models.anthropic(model) {
		return c.forward("anthropic", payload, plan, "baseURL", stripPath(base, firstVersion))
	}
	if modelOwner(model) == "deepseek" {
		return c.forward("deepseek", payload, plan, "baseURL", base, "sdkType", "openai")
	}
	c.nested = true
	c.Route.Options = c.Route.Options.With("baseURL", base)
	return c.openAI(openAIRuntime{
		baseURL: "https://opencode.ai/zen/go/v1",
		payload: func(_ *conversion, payload *js.Object) (*js.Object, error) {
			return openCodePayload(models, payload), nil
		},
		responses: func(_ *conversion, payload *js.Object) *js.Object {
			if isOpenAIReasoningModel(js.AsString(payload.Get("model"))) {
				return pruneReasoning(payload)
			}
			return payload
		},
	}, payload, plan)
}

func openCodePayload(models openCodeModels, payload *js.Object) *js.Object {
	model := js.AsString(payload.Get("model"))
	if slices.Contains(models.responses, model) {
		return payload.With("apiMode", "responses")
	}
	if isOpenAIReasoningModel(model) {
		return pruneReasoning(payload)
	}
	kimi := parseKimi(model)
	isKimi := kimi != nil && (kimi.major > 2 || kimi.major == 2 && kimi.minor >= 0)
	interleaved := matchesAny(model, models.interleaved)
	if !isKimi && !interleaved {
		return payload
	}
	mode := js.AsObject(payload.Get("thinking")).Get("type")
	always := kimi.alwaysThinks()
	disabled := !always && mode == "disabled"
	history, _ := js.AsArray(payload.Get("messages"))
	messages := mapObjects(history, func(message *js.Object) *js.Object {
		next := message
		if content := message.Get("content"); isKimi && (js.Nullish(content) || content == "") {
			next = message.With("content", " ")
		}
		return replayReasoningContent(next, optional(!disabled, " "))
	})
	format, tools := payload.Get("response_format"), payload.Get("tools")
	if isKimi {
		record := js.AsObject(format)
		if schema := js.AsObject(record.Get("json_schema")); js.Truthy(schema.Get("schema")) {
			format = record.With("json_schema", schema.With("schema", withoutNullEnums(schema.Get("schema"))))
		}
		if list, ok := js.AsArray(tools); ok {
			tools = mapObjects(list, func(tool *js.Object) *js.Object {
				fn := js.AsObject(tool.Get("function"))
				parameters := fn.Get("parameters")
				if js.Truthy(parameters) {
					parameters = withoutNullEnums(parameters)
				}
				return tool.With("function", fn.Clone().Set("parameters", parameters))
			})
		}
	}
	body := payload.Without("reasoning_effort", "thinking").Set("messages", messages).
		Set("response_format", format).Set("tools", tools)
	if effort := payload.Get("reasoning_effort"); !disabled && js.Truthy(effort) && (!kimi.takesEffort() || effort == "max") {
		body.Set("reasoning_effort", effort)
	}
	if !kimi.takesEffort() && (mode == "enabled" || mode == "disabled" && !always) {
		body.Set("thinking", js.Obj("type", mode))
	}
	return body.Set("stream", defaultStream(payload))
}

// withoutNullEnums is sanitizeJsonSchema: the plan refuses nullable enums and types.
func withoutNullEnums(schema any) any {
	if list, ok := js.AsArray(schema); ok {
		return mapped(list, withoutNullEnums)
	}
	record := js.AsObject(schema)
	if record == nil {
		return schema
	}
	out := js.Obj()
	for key, value := range record.All() {
		list, isList := js.AsArray(value)
		switch {
		case key == "enum" && isList:
			if kept := filter(list, func(item any) bool { return item != nil }); len(kept) > 0 {
				out.Set(key, kept)
			}
		case key == "type" && len(list) >= 2 && contains(list, "null"):
			kept := filter(list, func(item any) bool { return item != nil && item != "null" })
			if len(kept) == 1 {
				out.Set(key, kept[0])
			} else if len(kept) > 1 {
				out.Set(key, kept)
			}
		case key == "properties" || key == "$defs" || key == "definitions":
			nested := js.Obj()
			for name, child := range js.AsObject(value).All() {
				nested.Set(name, withoutNullEnums(child))
			}
			out.Set(key, nested)
		default:
			out.Set(key, withoutNullEnums(value))
		}
	}
	return out
}
