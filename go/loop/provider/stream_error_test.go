package provider

import (
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Old error types are numbers. The page picks its card by them, so they have
// to stay numbers.
func TestAStreamErrorKeepsItsClassification(t *testing.T) {
	for data, want := range map[string]string{
		`{"message":"Forbidden","type":403,"body":{"plan":"free"}}`:              `{"type":403,"body":{"plan":"free"},"errorType":403,"_responseBody":{"plan":"free"}}`,
		`{"errorType":429,"type":"x","error":{"message":"slow"},"provider":"p"}`: `{"errorType":429,"type":"x","error":{"message":"slow"},"provider":"p","_responseBody":{"error":{"message":"slow"},"provider":"p"}}`,
		`{"message":"m","type":"InvalidProviderAPIKey"}`:                         `{"type":"InvalidProviderAPIKey","errorType":"InvalidProviderAPIKey"}`,
		`{"message":"m","errorType":418,"type":"InvalidProviderAPIKey"}`:         `{"errorType":418,"type":"InvalidProviderAPIKey"}`,
		`{"message":"m","errorType":null,"type":500}`:                            `{"errorType":500,"type":500}`,
		`{"message":"m","type":"api_error"}`:                                     `{"type":"api_error"}`,
	} {
		value, err := js.Parse(data)
		if err != nil {
			t.Fatal(err)
		}
		if got := string(js.Stringify(streamExecutionError(value).Detail)); got != want {
			t.Errorf("%s: got %s", data, got)
		}
	}
}
