package modelruntime

import (
	"net"
	"os"
	"strings"
	"syscall"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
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

func TestALostConnectionDoesNotNameItsAddresses(t *testing.T) {
	at := func(port int) net.Addr { return &net.TCPAddr{IP: net.IPv4(192, 0, 2, 1), Port: port} }
	lost := lostConnection(&net.OpError{Op: "read", Net: "tcp", Source: at(1), Addr: at(2), Err: os.NewSyscallError("read", syscall.ETIMEDOUT)})
	if said := js.AsString(lost.behind().Get("message")); strings.Contains(said, "192.0.2.1") || !strings.HasPrefix(said, "read ") {
		t.Fatal(said)
	}
}

func TestOpenRouterRawErrorUnwrappingAndRequestBodyTooLarge(t *testing.T) {
	body := js.Obj(
		"code", float64(400),
		"message", "Provider returned error",
		"metadata", js.Obj(
			"provider_name", "Google",
			"raw", `{"error":{"code":400,"message":"The provided file exceeds the maximum supported size limit."}}`,
		),
	)
	r := &reading{endpoint: "https://openrouter.ai/api/v1", provider: "openrouter"}
	failure := r.openAIFailure(apiError(400, body, "[400 ]Provider returned error", nil))
	if failure.Type != "RequestBodyTooLarge" {
		t.Fatalf("expected RequestBodyTooLarge, got %q", failure.Type)
	}
	errObj := js.AsObject(failure.Detail.Get("error"))
	if got := js.AsString(errObj.Get("message")); got != "The provided file exceeds the maximum supported size limit." {
		t.Fatalf("expected unwrapped message, got %q", got)
	}
}

func TestGoogleStreamDisconnectClassification(t *testing.T) {
	s := &modelStream{reading: &reading{provider: "google"}}
	out := s.googleStreamError(&ModelError{
		Name:    "TypeError",
		Message: "terminated",
		Cause:   &ModelError{Name: "SocketError", Message: "other side closed", code: "UND_ERR_SOCKET"},
	}, false)
	if got := js.AsString(out.Get("type")); got != "ProviderStreamInterrupted" {
		t.Fatalf("expected ProviderStreamInterrupted, got %q", got)
	}
}

func TestHasZeroOutputAndZeroBilling(t *testing.T) {
	if !((*Completion)(nil)).HasZeroOutputAndZeroBilling() {
		t.Fatal("nil completion should be zero-output/zero-billing")
	}
	if !(&Completion{}).HasZeroOutputAndZeroBilling() {
		t.Fatal("empty completion should be zero-output/zero-billing")
	}
	if (&Completion{Content: "hello"}).HasZeroOutputAndZeroBilling() {
		t.Fatal("text completion must not be zero-output")
	}
	if !(&Completion{ReportedCost: js.Undefined}).HasZeroOutputAndZeroBilling() {
		t.Fatal("completion with Undefined ReportedCost should be zero-output/zero-billing")
	}
	if (&Completion{ReportedCost: 0.0012}).HasZeroOutputAndZeroBilling() {
		t.Fatal("completion with provider-reported cost must not be zero-billing")
	}
	if (&Completion{Usage: js.Obj("cost", 0.01)}).HasZeroOutputAndZeroBilling() {
		t.Fatal("billed completion must not be zero-billing")
	}
	if (&Completion{Usage: js.Obj("totalOutputTokens", float64(5))}).HasZeroOutputAndZeroBilling() {
		t.Fatal("output-token completion must not be zero-billing")
	}
}
