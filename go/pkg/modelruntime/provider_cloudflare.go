package modelruntime

import (
	"net/url"
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/cloudflare.

const cloudflareAPI = "https://api.cloudflare.com"

// IsCloudflareAddress tells the address of a gateway from the id of an account.
// Cloudflare's one setting takes either.
func IsCloudflareAddress(typed string) bool { return strings.HasPrefix(typed, "http") }

func (c *conversion) cloudflare(payload *js.Object) (*Request, error) {
	base := js.AsString(c.option("baseURLOrAccountID"))
	switch {
	case base == "", !IsCloudflareAddress(base) && c.Route.APIKey == "":
		return nil, &RefusedError{Type: "InvalidProviderAPIKey", Message: "the Cloudflare account is missing"}
	case !IsCloudflareAddress(base):
		base = cloudflareAPI + "/client/v4/accounts/" + base + "/ai/run/"
	case !strings.HasSuffix(base, "/"):
		base += "/"
	}
	from, err := url.Parse(base)
	if err != nil {
		return nil, badInput("the Cloudflare address is invalid")
	}
	from.Host = strings.ToLower(from.Host)
	// Relative to the address, whatever the name of the model looks like.
	to, err := from.Parse("./" + js.AsString(payload.Get("model")))
	if err != nil {
		return nil, badInput("the Cloudflare model is invalid")
	}
	tools := js.Undefined
	if list, ok := js.AsArray(payload.Get("tools")); ok {
		tools = mapped(list, func(tool any) any { return get(tool, "function") })
	}
	body := js.Obj("tools", tools).Assign(payload.Without("messages", "model", "tools", "apiMode", "dropMismatchedThinking", "preserveThinking")).Set("messages", withoutReasoning(payload))
	var headers headerSet
	headers.set("content-type", "application/json")
	if c.Route.APIKey != "" {
		headers.set("authorization", "Bearer "+c.Route.APIKey)
	}
	target := to.String()
	r := &reading{
		model: js.AsString(payload.Get("model")), streaming: true, address: base, endpoint: maskCloudflareAccount(target),
		unreachable: unreachableFetch, open: (*modelStream).openCloudflare,
	}
	r.refuse = r.cloudflareFailure
	return &Request{
		Method: "POST", URL: target, Headers: headers, reading: r,
		Body: js.Stringify(c.Route.Rewrites.apply(target, body)),
	}, nil
}

var cloudflareAccount = regexp.MustCompile(`(?i)/[\da-f]{32}/`)

// maskCloudflareAccount is desensitizeCloudflareUrl.
func maskCloudflareAccount(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return address
	}
	origin := u.Scheme + "://" + u.Host
	path := u.EscapedPath()
	if !strings.HasPrefix(address, cloudflareAPI) {
		if origin = desensitizeURL(origin); strings.HasSuffix(origin, "/") {
			path = strings.TrimPrefix(path, "/")
		}
	}
	if at := cloudflareAccount.FindStringIndex(path); at != nil {
		path = path[:at[0]] + "/****/" + path[at[1]:]
	}
	if u.RawQuery != "" {
		path += "?" + u.RawQuery
	}
	return origin + path
}
