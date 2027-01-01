package modelruntime

import (
	"encoding/base64"
	"errors"
	"net"
	"net/url"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/ollama and the browser build of the ollama package.

func (c *conversion) ollama(payload *js.Object) (*Request, error) {
	host := js.AsString(c.option("baseURL"))
	if host != "" && !isURL(host) {
		return nil, &RefusedError{Type: "InvalidOllamaArgs", Message: "Invalid URL"}
	}
	base, secure, err := ollamaHost(host)
	if err != nil {
		return nil, &RefusedError{Type: "TypeError", Message: "Invalid URL"}
	}
	history, _ := js.AsArray(payload.Get("messages"))
	messages := make([]any, len(history))
	for i, item := range history {
		next, err := c.ollamaMessage(js.AsObject(item))
		if err != nil {
			return nil, err
		}
		messages[i] = next
	}
	temperature := payload.Get("temperature")
	if !js.IsUndefined(temperature) {
		temperature = js.ToNumber(temperature) / 2
	}
	body := js.Obj(
		"messages", messages, "model", payload.Get("model"), "options", js.Obj(
			"frequency_penalty", payload.Get("frequency_penalty"), "presence_penalty", payload.Get("presence_penalty"),
			"temperature", temperature, "top_p", payload.Get("top_p"),
		), "stream", true, "tools", payload.Get("tools"),
	)
	var headers headerSet
	headers.set("content-type", "application/json")
	headers.set("accept", "application/json")
	if secure == "ollama.com" {
		if key, _ := c.env("OLLAMA_API_KEY"); key != "" {
			headers.set("authorization", "Bearer "+key)
		}
	}
	r := &reading{provider: "ollama", model: js.AsString(payload.Get("model")), streaming: true, open: (*modelStream).openOllama, unreachable: unreachableOllama, refuse: ollamaFailure}
	target := base + "/api/chat"
	return &Request{
		Method: "POST", URL: target, Headers: headers, Body: js.Stringify(c.Route.Rewrites.apply(target, body)), reading: r,
	}, nil
}

// ollamaHost is formatHost. secure is the host name of an https address.
func ollamaHost(host string) (base, secure string, err error) {
	if host == "" {
		return "http://127.0.0.1:11434", "", nil
	}
	explicit := strings.Contains(host, "://")
	if !explicit {
		host = "http://" + host
	}
	u, err := url.Parse(js.Trim(host))
	if err != nil {
		return "", "", err
	}
	name, port := strings.ToLower(u.Hostname()), u.Port()
	if u.Scheme == "http" && port == "80" || u.Scheme == "https" && port == "443" {
		port = "" // which the URL parser drops
	}
	switch {
	case port != "":
	case !explicit:
		port = "11434"
	case u.Scheme == "https":
		port = "443"
	default:
		port = "80"
	}
	if u.Scheme == "https" {
		secure = name
	}
	if strings.Contains(name, ":") {
		name = "[" + name + "]"
	}
	user := ""
	if u.User != nil && u.User.Username() != "" {
		user = u.User.String() + "@"
	}
	return strings.TrimSuffix(u.Scheme+"://"+user+name+":"+port+u.EscapedPath(), "/"), secure, nil
}

func (c *conversion) ollamaMessage(message *js.Object) (*js.Object, error) {
	content := message.Get("content")
	thinking := reasoningText(message)
	if text, ok := content.(string); ok {
		out := js.Obj("content", text, "role", message.Get("role"))
		if js.Truthy(thinking) {
			out.Set("thinking", thinking)
		}
		return out, nil
	}
	parts, ok := js.AsArray(content)
	if !ok {
		return nil, &RefusedError{Type: "OllamaBizError", Message: "message.content is not iterable"}
	}
	text := any("")
	var images []any
	for _, item := range parts {
		part := js.AsObject(item)
		switch part.Get("type") {
		case "text":
			text = part.Get("text")
		case "image_url":
			uri := js.AsString(js.AsObject(part.Get("image_url")).Get("url"))
			if _, data, ok := splitDataURI(uri); ok {
				images = append(images, data)
			} else if isURL(uri) {
				if source, _ := c.download(uri, wholeFile); source != nil {
					images = append(images, base64.StdEncoding.EncodeToString(source.Data))
				}
			}
		}
	}
	out := js.Obj("content", text, "role", message.Get("role"))
	if js.Truthy(thinking) {
		out.Set("thinking", thinking)
	}
	if len(images) > 0 {
		out.Set("images", images)
	}
	return out, nil
}

func unreachableOllama(err error) *ModelError {
	thrown := unreachableFetch(err)
	var failed *net.OpError
	if !errors.As(err, &failed) || failed.Op == "dial" {
		thrown.code = "refused"
	}
	return thrown
}

// ollamaFailure is toRuntimeError.
func ollamaFailure(e *ModelError) *Failure {
	kind := "OllamaBizError"
	detail := js.Obj()
	if said := strings.ToLower(e.Message); said == "fetch failed" || said == "failed to fetch" {
		kind = "ProviderNetworkError"
		if !e.unsent || e.code == "refused" {
			// The TypeScript code asks the service for its models to tell the two apart.
			kind = "OllamaServiceUnavailable"
			return &Failure{Type: kind, Name: e.Name, Message: e.Message, Detail: js.Obj(
				"error", js.Obj("message", "please check whether your ollama service is available"), "errorType", kind, "provider", "ollama",
			)}
		}
	}
	if list, ok := js.AsArray(e.body); ok {
		for i, item := range list {
			detail.Set(js.ToString(float64(i)), item)
		}
	} else if record := js.AsObject(e.body); record != nil {
		detail = record.Clone()
	}
	status := js.Undefined
	if e.status != 0 {
		status = float64(e.status)
	}
	detail.Set("message", js.ToString(js.Or(maybe(e.body, "message"), e.Message))).Set("name", e.Name).Set("status_code", status)
	return &Failure{Type: kind, Name: e.Name, Message: e.Message, Detail: js.Obj("error", detail, "errorType", kind, "provider", "ollama")}
}
