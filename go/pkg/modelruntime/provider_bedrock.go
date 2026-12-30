package modelruntime

import (
	"crypto/hmac"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of the request side of providers/bedrock.

//go:embed bedrock_hour.txt
var bedrockHourIDs string

var bedrockHourModels = strings.Fields(bedrockHourIDs)
var bedrockRegion = regexp.MustCompile(`^(?:global|us|eu|apac|au|jp|ca|in)\.`)

func supportsBedrockHour(id string) bool {
	return slices.Contains(bedrockHourModels, bedrockRegion.ReplaceAllString(id, ""))
}

// Bedrock takes a 20 MB body and 3.75 MB per image.
var bedrockImageBudget = imageBudget{lowWatermark: 0.6, maxImage: MaxImageBase64, total: 12 * megabyte}

var hostLabel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,62}$`)

func (c *conversion) bedrock(payload *js.Object) (*Request, error) {
	region, ok := c.option("region").(string)
	if !ok {
		region = "us-east-1"
	}
	// It becomes a part of the host. This is the check and the text of AWS's library.
	if !hostLabel.MatchString(region) || strings.HasSuffix(region, "-") {
		return nil, &RefusedError{Type: "ProviderBizError", Message: `Region not accepted: region="` + region + `" is not a valid hostname component.`}
	}
	model := js.AsString(payload.Get("model"))
	r := &reading{
		provider: c.Route.Provider, model: model, region: region, streaming: true, unreachable: unreachableAWS,
	}
	if strings.HasPrefix(model, "meta") {
		prompt, err := llamaPrompt(payload.Get("messages"))
		if err != nil {
			return nil, err
		}
		body := js.Obj("max_gen_len", js.Or(payload.Get("max_tokens"), 400.0), "prompt", prompt)
		r.refuse, r.open = r.bedrockFailure, (*modelStream).openLlama
		return c.bedrockRequest(region, model, body, r), nil
	}

	body, err := c.bedrockMessages(payload, model)
	if err != nil {
		return nil, err
	}
	ttl, target := payload.Get("contextCachingTTL"), c.mappedModel(model)
	if js.IsUndefined(ttl) && parseClaudeModel(target) != nil || ttl == "1h" && supportsBedrockHour(target) {
		body = withLongStepCache(body, ttl)
	}
	if js.Truthy(payload.Get("dropMismatchedThinking")) && takesBinding(body.Get("thinking")) {
		// Bedrock takes betas in the body, not as a header.
		body.Set("anthropic_beta", []any{thinkingBindingBeta})
		dropMismatched(body)
	}
	caching := payload.With("enabledContextCaching", js.IsUndefined(payload.Get("enabledContextCaching")) || js.Truthy(payload.Get("enabledContextCaching")))
	r.price = c.price(c.Route.Provider, model)
	r.cacheTTL = requestedCacheTTL(caching, body, true)
	r.refuse, r.open = r.bedrockClaudeFailure, (*modelStream).openBedrockClaude
	return c.bedrockRequest(region, c.mappedModel(model), body, r), nil
}

func (c *conversion) bedrockMessages(payload *js.Object, model string) (*js.Object, error) {
	effort := resolveAnthropicEffort(model, payload.Get("effort"), payload.Get("reasoning_effort"))
	messages, _ := js.AsArray(payload.Get("messages"))
	caching := js.IsUndefined(payload.Get("enabledContextCaching")) || js.Truthy(payload.Get("enabledContextCaching"))
	maxTokens := resolveMessagesMaxTokens(c, payload, model, "bedrock")

	system := js.Undefined
	if prompt := systemPrompt(messages); prompt != "" {
		cache := js.Undefined
		if caching {
			cache = ephemeral()
		}
		system = []any{js.Obj("cache_control", cache, "text", prompt, "type", "text")}
	}
	conversation := filter(messages, func(message any) bool { return js.AsObject(message).Get("role") != "system" })
	upstream := c.mappedModel(model)
	conversation = withAcceptedToolUseIDs(replayClaudeThinking(conversation), model, upstream)
	history, err := c.anthropicHistory(conversation, caching, bedrockImageBudget)
	if err != nil {
		// Nothing here gives the error a LobeHub type.
		var refused *RefusedError
		if errors.As(err, &refused) {
			err = &RefusedError{Type: "Error", Message: refused.Message}
		}
		return nil, err
	}
	tools := js.Undefined
	if list := anthropicTools(payload.Get("tools"), caching); list != nil {
		tools = list
	}
	body := js.Obj("anthropic_version", "bedrock-2023-05-31", "max_tokens", maxTokens,
		"messages", stripAssistantPrefill(upstream, history), "system", system, "tools", tools)

	thinking := resolveClaudeThinking(js.AsObject(payload.Get("thinking")), maxTokens, model, upstream)
	if thinking != nil && thinking.Get("type") != "disabled" {
		if thinking.Get("type") == "adaptive" && js.Truthy(effort) {
			body.Set("output_config", js.Obj("effort", effort))
		}
		return body.Set("thinking", thinking), nil
	}
	if js.Truthy(effort) && !(thinking != nil && rejectsDisabledThinkingAtEffort(model, effort)) {
		body.Set("output_config", js.Obj("effort", effort))
	}
	if thinking != nil {
		body.Set("thinking", thinking)
	}
	temperature, topP := resolveModelSampling(model, payload.Get("temperature"), payload.Get("top_p"), true)
	return body.Set("temperature", temperature).Set("top_p", topP), nil
}

// llamaPrompt is experimental_buildLlama2Prompt.
func llamaPrompt(value any) (string, error) {
	messages, _ := js.AsArray(value)
	var b strings.Builder
	b.WriteString("<s>[INST] ")
	for i, item := range messages {
		message := js.AsObject(item)
		content, role := message.Get("content"), message.Get("role")
		switch {
		case role == "user":
			text, ok := content.(string)
			if !ok {
				return "", &RefusedError{Type: "TypeError", Message: "content.trim is not a function"}
			}
			b.WriteString(js.Trim(text))
		case role == "assistant":
			b.WriteString(" [/INST] " + js.ToString(content) + "</s><s>[INST] ")
		case role == "system" && i == 0:
			b.WriteString("<<SYS>>\n" + js.ToString(content) + "\n<</SYS>>\n\n")
		default:
			return "", &RefusedError{Type: "Error", Message: "Invalid message role: " + js.ToString(role)}
		}
	}
	return b.String() + " [/INST]", nil
}

func (c *conversion) bedrockRequest(region, model string, body *js.Object, r *reading) *Request {
	var headers headerSet
	headers.set("content-type", "application/json")
	headers.set("x-amzn-bedrock-accept", "application/json")
	if c.Route.APIKey != "" {
		headers.set("authorization", "Bearer "+c.Route.APIKey)
	}
	target := "https://bedrock-runtime." + region + "." + awsDomain(region) + "/model/" + awsEscape(model) + "/invoke-with-response-stream"
	return &Request{
		Client: AWSClient, Method: "POST", URL: target, Headers: headers, Body: js.Stringify(c.Route.Rewrites.apply(target, body)), reading: r,
	}
}

// awsDomain is where a region's partition lives.
func awsDomain(region string) string {
	for _, p := range [][2]string{
		{"cn-", "amazonaws.com.cn"}, {"eusc-", "amazonaws.eu"}, {"us-isob-", "sc2s.sgov.gov"}, {"us-isof-", "csp.hci.ic.gov"},
		{"eu-isoe-", "cloud.adc-e.uk"}, {"us-iso-", "c2s.ic.gov"},
	} {
		if strings.HasPrefix(region, p[0]) {
			return p[1]
		}
	}
	return "amazonaws.com"
}

// awsEscape leaves only the characters AWS calls unreserved.
func awsEscape(text string) string {
	return strings.ReplaceAll(url.QueryEscape(text), "+", "%20")
}

// AWSCredentials sign a Bedrock request. A channel with a Bedrock API key uses
// Route.APIKey instead.
type AWSCredentials struct{ AccessKeyID, SecretAccessKey, SessionToken string }

// SignAWS adds an AWS Signature Version 4 to a Bedrock request. A signature is
// only good for a few minutes, so each attempt needs its own.
func (r *Request) SignAWS(credentials AWSCredentials, now time.Time) error {
	u, err := url.Parse(r.URL)
	if err != nil {
		return err
	}
	headers := headerSet(slices.DeleteFunc(slices.Clone(r.Headers), func(h Header) bool {
		return h.Name == "authorization" || strings.HasPrefix(h.Name, "x-amz-")
	}))
	hash := sha256.Sum256(r.Body)
	stamp := now.UTC().Format("20060102T150405Z")
	headers.set("x-amz-date", stamp)
	headers.set("x-amz-content-sha256", hex.EncodeToString(hash[:]))
	if credentials.SessionToken != "" {
		headers.set("x-amz-security-token", credentials.SessionToken)
	}
	region := strings.Split(u.Host, ".")[1]
	headers.set("authorization", awsAuthorization(credentials, r.Method, u, headers, region, "bedrock", stamp))
	r.Headers = headers
	return nil
}

func awsAuthorization(credentials AWSCredentials, method string, u *url.URL, headers []Header, region, service, stamp string) string {
	signed := []string{"host:" + u.Host}
	payload := ""
	for _, h := range headers {
		signed = append(signed, strings.ToLower(h.Name)+":"+strings.Join(strings.Fields(h.Value), " "))
		if h.Name == "x-amz-content-sha256" {
			payload = h.Value
		}
	}
	slices.Sort(signed)
	names := make([]string, len(signed))
	for i, line := range signed {
		names[i], _, _ = strings.Cut(line, ":")
	}
	path := strings.Split(u.EscapedPath(), "/")
	for i := range path {
		path[i] = awsEscape(path[i])
	}
	list := strings.Join(names, ";")
	request := strings.Join([]string{method, strings.Join(path, "/"), "", strings.Join(signed, "\n") + "\n", list, payload}, "\n")
	hash := sha256.Sum256([]byte(request))
	scope := strings.Join([]string{stamp[:8], region, service, "aws4_request"}, "/")
	mac := func(key []byte, text string) []byte {
		h := hmac.New(sha256.New, key)
		h.Write([]byte(text))
		return h.Sum(nil)
	}
	key := []byte("AWS4" + credentials.SecretAccessKey)
	for _, part := range strings.Split(scope, "/") {
		key = mac(key, part)
	}
	signature := mac(key, "AWS4-HMAC-SHA256\n"+stamp+"\n"+scope+"\n"+hex.EncodeToString(hash[:]))
	return "AWS4-HMAC-SHA256 Credential=" + credentials.AccessKeyID + "/" + scope + ", SignedHeaders=" + list +
		", Signature=" + hex.EncodeToString(signature)
}
