package agentruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// revive reads an error of the vectors: `{exception}` stands for an Error.
func revive(err any) any {
	fields := js.AsObject(get(err, "exception"))
	if fields == nil {
		return err
	}
	if !fields.Has("name") {
		fields = fields.With("name", "Error")
	}
	return Exception{Fields: fields}
}

func normalized(in *js.Object) (any, error) {
	return NormalizeToolError(revive(in.Get("error")), js.AsString(in.Get("fallback"))), nil
}

func TestErrors(t *testing.T) {
	compare(t, "errors", map[string]answer{
		"model": func(in *js.Object) (any, error) {
			err, provider := revive(in.Get("error")), js.AsString(in.Get("provider"))
			failure := ClassifyModelError(err)
			kind := "stop"
			if failure.Retry {
				kind = "retry"
			}
			delays := []any{}
			for attempt := 1; attempt <= 7; attempt++ {
				if delay, ok := ModelRetryDelay(provider, err, attempt); ok {
					delays = append(delays, float64(delay))
				} else {
					delays = append(delays, nil)
				}
			}
			return js.Obj("code", failure.Code, "delays", delays, "kind", kind, "maxAttempts", float64(MaxModelAttempts(provider)), "message", failure.Message), nil
		},
		"tool": normalized,
		"settle": func(in *js.Object) (any, error) {
			result := in.Clone()
			for _, key := range []string{"error", "errorData"} {
				if in.Has(key) {
					result.Set(key, revive(in.Get(key)))
				}
			}
			settled := SettleFailedTool(result)
			if in.Has("errorData") {
				settled.Set("errorData", js.Undefined)
			}
			return settled, nil
		},
		"toolRetry": func(in *js.Object) (any, error) {
			attempt := 1
			for RetryTool(in, attempt) {
				attempt++
			}
			return float64(attempt), nil
		},
		"truncate": func(in *js.Object) (any, error) {
			return TruncateToolResult(js.AsString(in.Get("content")), int(number(in.Get("limit")))), nil
		},
	})
}
