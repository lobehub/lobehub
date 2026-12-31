package modelruntime

import (
	"errors"
	"math"
	"net/url"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/google and the parts of @google/genai that shape the request.

const googleAPI = "https://generativelanguage.googleapis.com"

var safetyThresholds = []string{"BLOCK_LOW_AND_ABOVE", "BLOCK_MEDIUM_AND_ABOVE", "BLOCK_NONE", "BLOCK_ONLY_HIGH", "OFF"}

func (c *conversion) generateContent(vertex bool, payload *js.Object) (*Request, error) {
	if !vertex && c.Route.APIKey == "" {
		return nil, errNoKey()
	}
	requested := js.AsString(payload.Get("model"))
	model := c.mappedModel(requested)
	// Some limits follow the requested model, others the one it is mapped to.
	asked, sent := parseGoogleModel(requested), parseGoogleModel(model)
	history, _ := js.AsArray(payload.Get("messages"))

	if !vertex {
		if c.base = js.AsString(c.option("baseURL")); c.base == "" {
			c.base = googleAPI
		}
	}
	contents, err := c.googleContents(sent, model, history)
	if err != nil {
		var refused *RefusedError
		if errors.As(err, &refused) {
			return nil, &RefusedError{Type: "ProviderBizError", Message: refused.Message}
		}
		return nil, err
	}
	if sent.omitsGenerationParams() {
		for len(contents) > 0 && js.AsObject(contents[len(contents)-1]).Get("role") == "model" {
			contents = contents[:len(contents)-1]
		}
	}
	if len(contents) == 0 {
		return nil, &RefusedError{Type: "ProviderBizError", Message: "contents are required"}
	}

	body := js.Obj("contents", contents)
	if system := systemPrompt(history); system != "" && asked.takesSystemInstruction() {
		body.Set("systemInstruction", js.Obj("parts", []any{js.Obj("text", system)}, "role", "user"))
	}
	body.Set("safetySettings", c.safetySettings(asked))
	if tools := googleTools(asked, payload); tools != nil {
		body.Set("tools", tools)
		if !vertex && asked.geminiAtLeast(3, 0) && mixesTools(tools) {
			body.Set("toolConfig", js.Obj("includeServerSideToolInvocations", true))
		}
	}
	body.Set("generationConfig", googleGenerationConfig(asked, sent, payload))

	target, err := c.googleURL(vertex, model)
	if err != nil {
		return nil, err
	}
	var headers headerSet
	headers.set("content-type", "application/json")
	if vertex {
		headers.set("authorization", "Bearer "+c.Route.APIKey)
	} else {
		headers.set("x-goog-api-key", c.Route.APIKey)
		headers.setAll(js.AsObject(c.option("defaultHeaders")))
	}
	r := &reading{
		provider: c.Route.Provider, model: requested, upstream: model, price: c.price(c.Route.Provider, requested), streaming: true,
		thoughtScope: c.signatureScope("thought_signature", model, "google_generate_content"), unreachable: unreachableGoogle,
		open: func(s *modelStream, accept func()) { s.openGoogle(vertex, accept) },
	}
	r.refuse = r.googleFailure
	return &Request{
		Client: GoogleClient, Method: "POST", URL: target, Headers: headers, reading: r, Body: js.Stringify(c.Route.Rewrites.apply(target, body)),
	}, nil
}

func googleGenerationConfig(asked, sent googleModel, payload *js.Object) *js.Object {
	config := js.Obj()
	set := func(key string, value any) {
		if !js.Nullish(value) {
			config.Set(key, value)
		}
	}
	images := asked.returnsImages()
	if !sent.omitsGenerationParams() && !sent.omitsSampling() {
		temperature := payload.Get("temperature")
		if images {
			n, ok := temperature.(float64)
			if !ok {
				n = 1
			}
			temperature = math.Min(n, 1)
		}
		set("temperature", temperature)
		set("topP", payload.Get("top_p"))
	}
	set("maxOutputTokens", payload.Get("max_tokens"))
	if images {
		set("responseModalities", []any{"Text", "Image"})
	}
	if asked.takesThinking() {
		level := payload.Get("thinkingLevel")
		if effort := js.AsString(payload.Get("reasoning_effort")); !js.Truthy(level) &&
			slices.Contains([]string{"minimal", "low", "medium", "high", "xhigh"}, effort) {
			level = effort
		}
		budget := payload.Get("thinkingBudget")
		if sent.omitsGenerationParams() {
			budget = js.Undefined
		}
		if thinking := sent.thinkingConfig(budget, level); thinking != nil {
			set("thinkingConfig", thinking)
		}
	}
	if images {
		image := js.Obj()
		if ratio := payload.Get("imageAspectRatio"); js.Truthy(ratio) && ratio != "auto" {
			image.Set("aspectRatio", ratio)
		}
		if size := payload.Get("imageResolution"); js.Truthy(size) {
			image.Set("imageSize", size)
		}
		if image.Len() > 0 {
			set("imageConfig", image)
		}
	}
	return config
}

func (c *conversion) safetySettings(model googleModel) []any {
	threshold := strings.ToUpper(js.Trim(js.AsString(c.option("safetyBlockThreshold"))))
	if !slices.Contains(safetyThresholds, threshold) {
		threshold = "BLOCK_NONE"
		if model.id == "gemini-2.0-flash-exp" {
			threshold = "OFF"
		}
	}
	var settings []any
	for _, category := range []string{"HATE_SPEECH", "SEXUALLY_EXPLICIT", "HARASSMENT", "DANGEROUS_CONTENT"} {
		settings = append(settings, js.Obj("category", "HARM_CATEGORY_"+category, "threshold", threshold))
	}
	return settings
}

// googleURL builds the address the SDK calls. Vertex AI ignores baseURL and
// derives the host from the location.
func (c *conversion) googleURL(vertex bool, model string) (string, error) {
	if model == "" || strings.Contains(model, "..") || strings.ContainsAny(model, "?&") {
		return "", &RefusedError{Type: "ProviderBizError", Message: "invalid model parameter"}
	}
	base, path := c.base, model
	if !strings.HasPrefix(model, "models/") && !strings.HasPrefix(model, "tunedModels/") {
		path = "models/" + model
	}
	version := "v1beta"
	if vertex {
		project, location := js.AsString(c.option("project")), js.AsString(c.option("location"))
		if location == "" {
			location = "global"
		}
		if project == "" {
			c.lack("route.options.project")
		}
		switch location {
		case "global":
			base = "https://aiplatform.googleapis.com"
		case "us", "eu":
			base = "https://aiplatform." + location + ".rep.googleapis.com"
		default:
			base = "https://" + location + "-aiplatform.googleapis.com"
		}
		switch publisher, name, found := strings.Cut(model, "/"); {
		case strings.HasPrefix(model, "publishers/"), strings.HasPrefix(model, "projects/"), strings.HasPrefix(model, "models/"):
			path = model
		case found:
			name, _, _ = strings.Cut(name, "/")
			path = "publishers/" + publisher + "/models/" + name
		default:
			path = "publishers/google/models/" + model
		}
		if !strings.HasPrefix(path, "projects/") {
			path = "projects/" + project + "/locations/" + location + "/" + path
		}
		version = "v1beta1"
	}
	u, err := url.Parse(js.Trim(strings.TrimSuffix(base, "/") + "/" + version + "/" + path + ":streamGenerateContent"))
	if err != nil || u.Host == "" {
		return "", &RefusedError{Type: "ProviderBizError", Message: "Invalid URL"}
	}
	u.Host = strings.ToLower(u.Host)
	u.RawQuery = "alt=sse"
	return u.String(), nil
}
