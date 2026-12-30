package modelclient

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"

	"google.golang.org/protobuf/encoding/protojson"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// spent is an answer that says how much of the model it used: 1000 tokens in,
// 400 of them from the cache, and 200 out.
const spent = `data: {"id":"c","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":"stop"}]}` + "\n\n" +
	`data: {"id":"c","choices":[],"usage":{"prompt_tokens":1000,"prompt_tokens_details":{"cached_tokens":400},"completion_tokens":200,"total_tokens":1200}}` + "\n\ndata: [DONE]\n\n"

func spend(out http.ResponseWriter) {
	out.Header().Set("Content-Type", "text/event-stream")
	_, _ = io.WriteString(out, spent)
}

// rates is a price of input tokens, with a tenth of it for cached ones and four
// times as much for the output.
func rates(rate float64) string {
	unit := func(name string, rate float64) any {
		return js.Obj("name", name, "rate", rate, "strategy", "fixed", "unit", "millionTokens")
	}
	return string(js.Stringify(js.Obj("units", []any{unit("textInput", rate), unit("textInput_cacheRead", rate/10), unit("textOutput", rate*4)})))
}

// costs is what rates(input) makes of spent.
func costs(input float64) float64 { return (600*input + 400*input/10 + 200*input*4) / 1e6 }

// The deployment knows what it charges for a call when it makes it. gpt-4o has
// another price in the list that is built in.
func TestTheGatewaySaysWhatACallCosts(t *testing.T) {
	u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Agent-Runtime-Pricing", rates(10))
		spend(out)
	})
	completion, err := u.Call(t.Context(), ask(paid("openai", "gpt-4o", "v1")), none)
	if err != nil {
		t.Fatal(err)
	}
	if got := completion.Usage.Get("cost"); got != costs(10) {
		t.Errorf("the call cost %v, not %v", got, costs(10))
	}
}

// logged collects what the client warns about.
func logged(u *Upstream) *strings.Builder {
	out := &strings.Builder{}
	u.Log = slog.New(slog.NewTextHandler(out, nil))
	return out
}

func priced(route *agentruntimev1.ModelRoute, pricing string) *agentruntimev1.ModelRoute {
	route.PricingJson = &pricing
	return route
}

const (
	unknownPrice = "the deployment has no price for a model"
	builtInPrice = "the deployment did not say what a model call costs"
	routePrice   = "the model gateway did not say what it charges"
	brokenPrice  = "the price of a model call cannot be read"
)

// gpt-4o costs 2.5 for a million tokens in the list that is built in, half of
// it for cached ones and 10 for the output.
const builtIn = (600*2.5 + 400*1.25 + 200*10) / 1e6

func TestPriceOfABilledCall(t *testing.T) {
	for name, c := range map[string]struct {
		route  *string
		header *string
		cost   any
		warned string
	}{
		"the gateway wins over the route":  {route: new(rates(3)), header: new(rates(10)), cost: costs(10)},
		"the route of an older gateway":    {route: new(rates(3)), cost: costs(3), warned: routePrice},
		"no price for the call":            {route: new(rates(3)), header: new("null"), cost: js.Undefined, warned: unknownPrice},
		"no price in the route":            {route: new("null"), cost: js.Undefined, warned: unknownPrice},
		"a price that is no JSON":          {route: new(rates(3)), header: new("{"), cost: js.Undefined, warned: brokenPrice},
		"a price that is no object":        {route: new("7"), cost: js.Undefined, warned: brokenPrice},
		"a turn from before the new field": {cost: builtIn, warned: builtInPrice},
		"an old turn with a new gateway":   {header: new(rates(10)), cost: costs(10)},
	} {
		t.Run(name, func(t *testing.T) {
			u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) {
				if c.header != nil {
					out.Header().Set("Agent-Runtime-Pricing", *c.header)
				}
				spend(out)
			})
			log := logged(u)
			route := paid("openai", "gpt-4o", "v1")
			route.PricingJson = c.route
			completion, err := u.Call(t.Context(), ask(route), none)
			if err != nil {
				t.Fatal(err)
			}
			if got := completion.Usage.Get("cost"); got != c.cost {
				t.Errorf("the call cost %v, not %v", got, c.cost)
			}
			if completion.Usage.Get("totalTokens") != 1200.0 {
				t.Errorf("the usage is %s", js.Stringify(completion.Usage))
			}
			if c.warned == "" && log.Len() > 0 || !strings.Contains(log.String(), c.warned) {
				t.Errorf("logged %q", log)
			}
			if c.warned != "" && (!strings.Contains(log.String(), "operationId=op_1") || !strings.Contains(log.String(), "model=gpt-4o") || !strings.Contains(log.String(), "llmCall=call_1")) {
				t.Errorf("the warning does not say what it is about: %q", log)
			}
		})
	}
}

// A refusal of the vendor has no price, which is nothing to warn about.
func TestARefusalHasNoPrice(t *testing.T) {
	u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Agent-Runtime-Channel-Id", "c-v1")
		refuse(out, http.StatusServiceUnavailable, "overloaded")
	})
	log := logged(u)
	if _, err := u.Call(t.Context(), ask(paid("openai", "gpt-4o", "v1")), none); failureOf(t, err).Status != http.StatusServiceUnavailable {
		t.Error(err)
	}
	if log.Len() > 0 {
		t.Errorf("logged %q", log)
	}
}

// A user's own account pays the vendor, so nobody but the host knows the price.
func TestPriceOfARoute(t *testing.T) {
	for name, c := range map[string]struct {
		pricing *string
		cost    any
	}{
		"said":                             {new(rates(3)), costs(3)},
		"none":                             {new("null"), js.Undefined},
		"a turn from before the new field": {nil, builtIn},
	} {
		t.Run(name, func(t *testing.T) {
			u, _, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) {
				// A vendor has no say in it.
				out.Header().Set("Agent-Runtime-Pricing", rates(99))
				spend(out)
			})
			route := u.route("openai", "", js.Obj("apiKey", "k"))
			route.Model, route.PricingJson = "gpt-4o", c.pricing
			completion, err := u.Call(t.Context(), ask(route), none)
			if err != nil {
				t.Fatal(err)
			}
			if got := completion.Usage.Get("cost"); got != c.cost {
				t.Errorf("the call cost %v, not %v", got, c.cost)
			}
		})
	}
}

// The next channel has a price of its own.
func TestPriceOfTheChannelThatAnswers(t *testing.T) {
	asked := 0
	u, _, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) {
		if asked++; asked == 1 {
			refuse(out, http.StatusUnauthorized, "no")
			return
		}
		spend(out)
	})
	first, second := u.route("openai", "", js.Obj("apiKey", "k")), u.route("openai", "", js.Obj("apiKey", "k"))
	completion, err := u.Call(t.Context(), ask(priced(first, rates(3)), priced(second, rates(5))), none)
	if err != nil {
		t.Fatal(err)
	}
	if got := completion.Usage.Get("cost"); got != costs(5) || asked != 2 {
		t.Errorf("the call cost %v, not %v, after %d requests", got, costs(5), asked)
	}
}

// A summary is written by the model of the turn or by one of its own.
func TestPriceOfASummary(t *testing.T) {
	u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) { spend(out) })
	for _, rate := range []float64{3, 5} {
		request := ask(priced(paid("openai", "gpt-4o", "v1"), rates(3)))
		request.Summary = true
		request.Route = priced(paid("openai", "gpt-4o", fmt.Sprint("v", rate)), rates(rate))
		completion, err := u.Call(t.Context(), request, none)
		if err != nil {
			t.Fatal(err)
		}
		if got := completion.Usage.Get("cost"); got != costs(rate) {
			t.Errorf("the summary cost %v, not %v", got, costs(rate))
		}
	}
}

// The gateway sends the request to another channel without a word about prices.
func TestPriceAfterTheGatewayMoved(t *testing.T) {
	for name, c := range map[string]struct {
		pricing, header *string
		model           string
		cost            any
	}{
		"the same model":                   {pricing: new(rates(3)), model: "gpt-4o", cost: costs(3)},
		"another model":                    {pricing: new(rates(3)), model: "gpt-4o-mini", cost: js.Undefined},
		"another model, said with it":      {pricing: new(rates(3)), header: new(rates(7)), model: "gpt-4o-mini", cost: costs(7)},
		"a turn from before the new field": {model: "gpt-4o", cost: builtIn},
	} {
		t.Run(name, func(t *testing.T) {
			u, _ := gated(t, func(out http.ResponseWriter, in *http.Request) {
				if in.Header.Get("Agent-Runtime-Route-Revision") == "v1" {
					out.Header().Set("Agent-Runtime-Gateway", "route")
					out.WriteHeader(http.StatusConflict)
					route, _ := protojson.Marshal(paid("openai", c.model, "v2"))
					_, _ = fmt.Fprintf(out, `{"route":%s}`, route)
					return
				}
				if c.header != nil {
					out.Header().Set("Agent-Runtime-Pricing", *c.header)
				}
				spend(out)
			})
			route := paid("openai", "gpt-4o", "v1")
			route.PricingJson = c.pricing
			// The second call of the turn goes to the new channel at once.
			for range 2 {
				completion, err := u.Call(t.Context(), ask(route), none)
				if err != nil {
					t.Fatal(err)
				}
				if got := completion.Usage.Get("cost"); got != c.cost {
					t.Errorf("the call cost %v, not %v", got, c.cost)
				}
			}
		})
	}
}
