package modelruntime

import (
	"net/url"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/azureai, the models Azure serves beyond OpenAI's.

const azureAIVersion = "2024-05-01-preview"

func (c *conversion) azureAI(payload *js.Object) (*Request, error) {
	if c.Route.APIKey == "" {
		return nil, errNoKey()
	}
	base := js.AsString(c.option("baseURL"))
	if base == "" {
		return nil, &RefusedError{Type: "InvalidProviderAPIKey", Message: "the Azure AI endpoint is missing"}
	}
	model := js.AsString(payload.Get("model"))
	stream := any(false)
	if !strings.Contains(model, "o1") {
		stream = defaultStream(payload)
	}
	messages := withoutReasoning(payload)
	if strings.Contains(model, "o1") || strings.Contains(model, "o3") {
		role := "developer"
		if matchesAny(model, noDeveloperRoleModels) {
			role = "user"
		}
		messages = mapObjects(messages, func(message *js.Object) *js.Object {
			if message.Get("role") == "system" {
				return message.With("role", role)
			}
			return message
		})
	}
	temperature, topP, choice := payload.Get("temperature"), payload.Get("top_p"), js.Undefined
	if strings.Contains(model, "o3") || strings.Contains(model, "o4") {
		temperature, topP = js.Undefined, js.Undefined
	}
	if js.Truthy(payload.Get("tools")) {
		choice = "auto"
	}
	body := js.Obj("messages", messages, "model", payload.Get("model")).
		Assign(payload.Without("messages", "model", "temperature", "top_p", "apiMode", "dropMismatchedThinking", "preserveThinking")).
		Set("stream", stream).Set("temperature", temperature).Set("tool_choice", choice).Set("top_p", topP)

	target, err := azureAIAddress(base)
	if err != nil {
		return nil, err
	}
	var headers headerSet
	headers.set("accept", "application/json")
	headers.set("content-type", "application/json")
	headers.set("api-key", c.Route.APIKey)
	headers.set("authorization", "Bearer "+c.Route.APIKey)
	r := &reading{
		model: model, unnamed: true, streaming: js.Truthy(stream), endpoint: maskAzureHost(base), address: base,
		unreachable: unreachableAzure, open: (*modelStream).openAzureAI,
	}
	r.refuse = r.azureAIFailure
	return &Request{
		Client: AzureClient, Method: "POST", URL: target, Headers: headers, reading: r,
		Body: js.Stringify(c.Route.Rewrites.apply(target, body)),
	}, nil
}

func azureAIAddress(base string) (string, error) {
	u, err := url.Parse(js.Trim(base))
	if err != nil || u.Host == "" {
		return "", badInput("the Azure AI endpoint is invalid")
	}
	u.Path = strings.TrimSuffix(u.Path, "/") + "/chat/completions"
	if !u.Query().Has("api-version") {
		if u.RawQuery != "" {
			u.RawQuery += "&"
		}
		u.RawQuery += "api-version=" + azureAIVersion
	}
	return u.String(), nil
}
