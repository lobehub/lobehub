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
