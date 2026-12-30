package worker

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
)

// rates is a price of input tokens and, four times that, of the output.
func rates(rate float64) string {
	return fmt.Sprintf(`{"units":[{"name":"textInput","rate":%g,"strategy":"fixed","unit":"millionTokens"},{"name":"textOutput","rate":%g,"strategy":"fixed","unit":"millionTokens"}]}`, rate, rate*4)
}

// What a run records is what the deployment charged for each of its calls: a
// summary, an answer, and one more after the price changed.
func TestARunRecordsWhatItsCallsCost(t *testing.T) {
	const usage = `data: {"id":"c","choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":100,"total_tokens":1100}}` + "\n\n"
	for name, c := range map[string]struct {
		billed bool
		// said are the prices the gateway gives, one for each call.
		said []string
		// route and summary are the prices the run starts with.
		route, summary string
		want           string
	}{
		"by the gateway":           {billed: true, said: []string{rates(1), rates(10), rates(20)}, route: rates(3), summary: rates(5), want: "0.0434 0.0420 0.0014 0.0420"},
		"by an older gateway":      {billed: true, route: rates(3), summary: rates(5), want: "0.0154 0.0084 0.0070 0.0084"},
		"by the account of a user": {route: rates(3), summary: rates(5), want: "0.0154 0.0084 0.0070 0.0084"},
		"with nothing known":       {billed: true, said: []string{"null", "null", "null"}, route: rates(3), summary: rates(5), want: "0.0000 0.0000 0.0000 0.0000"},
	} {
		t.Run(name, func(t *testing.T) {
			l := newLobehub(t)
			var asked []string
			answer := func(w http.ResponseWriter, r *http.Request) {
				n := len(asked)
				asked = append(asked, r.Header.Get("Agent-Runtime-Trigger"))
				w.Header().Set("Content-Type", "text/event-stream")
				if n < len(c.said) {
					w.Header().Set("Agent-Runtime-Pricing", c.said[n])
				}
				switch n {
				case 0:
					send(w, `"delta":{"content":"they talked"}`, `"delta":{},"finish_reason":"stop"`)
				case 1:
					send(w, `"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"math____add____builtin","arguments":"{}"}}]}`, `"delta":{},"finish_reason":"tool_calls"`)
				default:
					send(w, `"delta":{"content":"42"}`, `"delta":{},"finish_reason":"stop"`)
				}
				fmt.Fprint(w, usage)
				finish(w)
			}
			l.provider = answer
			gateway := httptest.NewServer(http.HandlerFunc(answer))
			t.Cleanup(gateway.Close)
			l.config.HostURL = gateway.URL

			request := l.request()
			var history []string
			for i := range 24 {
				role, text := []string{"user", "assistant"}[i%2], fmt.Sprintf("%d %s", i, strings.Repeat("words and words ", 40))
				l.exec(fmt.Sprintf(`INSERT INTO messages (id, role, content, user_id, topic_id, created_at) VALUES ('h%02d', '%s', '%s', 'u', 'tpc', now() - interval '1 hour' + %d * interval '1 second')`, i, role, text, i))
				history = append(history, fmt.Sprintf(`{"id":"h%02d","role":%q,"content":%q,"createdAt":%d,"updatedAt":%d}`, i, role, text, 1767323000000+i, 1767323000000+i))
			}
			request.Context.MaterialsJson = strings.Replace(request.Context.MaterialsJson, `"messages":[`, `"messages":[`+strings.Join(history, ",")+",", 1)
			request.Route.CardJson = `{"id":"m","providerId":"openai","contextWindowTokens":3000}`
			small := &agentruntimev1.ModelRoute{Provider: request.Route.Provider, Model: "small", ApiType: "openai", CardJson: `{"contextWindowTokens":100000}`, OptionsJson: request.Route.OptionsJson, Credential: request.Route.Credential}
			for _, r := range []struct {
				route *agentruntimev1.ModelRoute
				price string
			}{{request.Route, c.route}, {small, c.summary}} {
				r.route.PricingJson = &r.price
				if c.billed {
					r.route.Provider, r.route.Billed, r.route.Revision = "lobehub", true, r.route.Model
				}
			}
			request.Compression = &agentruntimev1.Compression{Enabled: true, SummaryRoute: small}

			_, err := l.worker().client.Start(t.Context(), request)
			ok(t, err)
			if f := l.finished(); f.GetStatus() != "done" {
				t.Fatal(f)
			}
			if len(asked) != 3 || c.billed && asked[0] != "context_compression" {
				t.Fatalf("asked for %q", asked)
			}
			// The run, its topic, which the budget of a goal reads, and the two models of the
			// run. A topic adds up its answers, as LobeHub does: a summary is not one of them.
			byModel := func(model string) string {
				return `coalesce((SELECT (m ->> 'totalCost')::numeric FROM agent_operations, jsonb_array_elements(cost -> 'llm' -> 'byModel') m WHERE m ->> 'model' = '` + model + `'), 0)`
			}
			got := l.read(`SELECT concat_ws(' ', round((SELECT total_cost FROM agent_operations)::numeric, 4), round((SELECT coalesce(total_cost, 0) FROM topics)::numeric, 4), round(` + byModel("small") + `, 4), round(` + byModel("m") + `, 4))`)
			if got != c.want {
				t.Errorf("recorded %s, not %s", got, c.want)
			}
		})
	}
}
