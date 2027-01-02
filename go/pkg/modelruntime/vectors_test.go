package modelruntime

import (
	"encoding/base64"
	"net/url"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelbank"
	"github.com/lobehub/lobehub/go/pkg/tokenestimator"
)

// TestVectors compares small values with what JavaScript and LobeHub's helpers
// return. scripts/record-parity.sh writes the file; AGENT_RUNTIME_VECTORS points the
// test at a larger one.
func TestVectors(t *testing.T) {
	names := []string{"testdata/vectors.jsonl", "testdata/costs.jsonl", "testdata/signatures.jsonl"}
	if other := os.Getenv("AGENT_RUNTIME_VECTORS"); other != "" {
		names = strings.Split(other, ",")
	}
	var content []byte
	for _, name := range names {
		part, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		content = append(content, part...)
	}
	failed, seen := 0, map[string]int{}
	for line := range strings.Lines(string(content)) {
		value, err := js.Parse(line)
		if err != nil {
			t.Fatal(err)
		}
		vector := js.AsObject(value)
		kind := js.AsString(vector.Get("kind"))
		seen[kind]++
		if got, want := runVector(kind, vector.Get("input")), vector.Get("output"); !reflect.DeepEqual(got, want) {
			if failed++; failed <= 20 {
				t.Errorf("%s %.300s\n  go: %v\nwant: %v", kind, js.Stringify(vector.Get("input")), got, want)
			}
		}
	}
	for _, kind := range []string{"json", "bytes", "base64", "omit", "tokens", "cost", "cacheTTL", "signature"} {
		if seen[kind] == 0 && os.Getenv("AGENT_RUNTIME_VECTORS") == "" {
			t.Errorf("no %s vectors", kind)
		}
	}
}

func runVector(kind string, input any) any {
	record := js.AsObject(input)
	switch kind {
	case "json":
		value, err := js.Parse(js.AsString(input))
		if err != nil {
			return nil
		}
		return string(js.Stringify(value))
	case "bytes":
		data, _ := base64.StdEncoding.DecodeString(js.AsString(record.Get("data")))
		return FileType(js.AsString(record.Get("mime")), data)
	case "base64":
		if mime := resolveBase64ImageType(js.AsString(record.Get("mime")), js.AsString(record.Get("data"))); mime != "" {
			return mime
		}
		return nil
	case "tokens":
		return float64(tokenestimator.TextTokens(js.AsString(input)))
	case "cost":
		pricing := js.AsObject(record.Get("pricing"))
		if pricing == nil {
			pricing = modelbank.DefaultCatalog().Pricing(js.AsString(record.Get("provider")), js.AsString(record.Get("model")))
		}
		var cost any
		if thrown := try(func() {
			if value, ok := chatCost(pricing, js.AsObject(record.Get("usage")), js.AsString(record.Get("ttl"))); ok {
				cost = value
			}
		}); thrown != nil {
			return js.Obj("error", thrown.Message)
		}
		return cost
	case "cacheTTL":
		if seconds := implicitCacheSeconds(js.AsString(input)); seconds != 0 {
			return seconds
		}
		return nil
	case "signature":
		u, err := url.Parse(js.AsString(record.Get("url")))
		if err != nil {
			return err.Error()
		}
		var headers headerSet
		headers.setAll(js.AsObject(record.Get("headers")).Without("host"))
		given := js.AsObject(record.Get("credentials"))
		credentials := AWSCredentials{
			AccessKeyID: js.AsString(given.Get("accessKeyId")), SecretAccessKey: js.AsString(given.Get("secretAccessKey")),
			SessionToken: js.AsString(given.Get("sessionToken")),
		}
		stamp := headers.get("x-amz-date")
		return awsAuthorization(credentials, js.AsString(record.Get("method")), u, headers, js.AsString(record.Get("region")), "bedrock", stamp)
	case "omit":
		var slots []imageSlot
		var users []int
		number := func(value any) int { n, _ := value.(float64); return int(n) }
		items, _ := js.AsArray(record.Get("slots"))
		for _, item := range items {
			slot := js.AsObject(item)
			slots = append(slots, imageSlot{
				number(slot.Get("bytes")), number(slot.Get("messageIndex")), number(slot.Get("userAnchorIndex")),
			})
		}
		items, _ = js.AsArray(record.Get("users"))
		for _, item := range items {
			users = append(users, number(item))
		}
		var omitted []int
		for i := range planImageOmissions(slots, users, imageBudget{lowWatermark: 0.6, total: 100}) {
			omitted = append(omitted, i)
		}
		slices.Sort(omitted)
		out := []any{}
		for _, i := range omitted {
			out = append(out, float64(i))
		}
		return out
	}
	return nil
}
