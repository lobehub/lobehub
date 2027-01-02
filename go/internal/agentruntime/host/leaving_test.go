package host

import (
	"bufio"
	"context"
	"net"
	"net/http"
	"strings"
	"testing"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
)

// What a host that leaves does to a call has the code with which the engine
// makes the call again, at the next host.
func TestAHostThatLeavesIsUnavailable(t *testing.T) {
	calls := map[string]func(*Client) error{
		"ExecuteTool": func(c *Client) error {
			return c.ExecuteTool(t.Context(), &agentruntimev1.ExecuteToolRequest{DispatchId: "d"}, func(*agentruntimev1.ExecuteToolEvent) error { return nil })
		},
		"OnTurnEvent": func(c *Client) error { return c.OnTurnEvent(t.Context(), &agentruntimev1.TurnEvent{EventId: "e"}) },
		"RelayModelCall": func(c *Client) error {
			return c.RelayModelCall(t.Context(), &agentruntimev1.RelayModelCallRequest{CallId: "c"}, func(*agentruntimev1.RelayModelCallEvent) error { return nil })
		},
	}
	leaves := map[string]func(net.Conn){
		"closes the port": nil,
		"resets a request that it has": func(conn net.Conn) {
			_ = conn.(*net.TCPConn).SetLinger(0)
		},
		"ends a request that it has": func(net.Conn) {},
		"says that it stops": func(conn net.Conn) {
			const body = `{"code":"unavailable","message":"this server stops"}`
			_ = (&http.Response{
				StatusCode: http.StatusServiceUnavailable, ProtoMajor: 1, ProtoMinor: 1, Close: true, ContentLength: int64(len(body)),
				Header: http.Header{"Content-Type": {"application/json"}}, Body: http.NoBody,
			}).Write(conn)
			_, _ = conn.Write([]byte(body))
		},
	}
	for how, leave := range leaves {
		for name, call := range calls {
			t.Run(name+" when it "+how, func(t *testing.T) {
				port, err := net.Listen("tcp", "127.0.0.1:0")
				if err != nil {
					t.Fatal(err)
				}
				defer port.Close()
				if leave == nil {
					port.Close()
				}
				go func() {
					for {
						conn, err := port.Accept()
						if err != nil {
							return
						}
						if r, err := http.ReadRequest(bufio.NewReader(conn)); err == nil {
							part := make([]byte, 1)
							_, _ = r.Body.Read(part)
						}
						leave(conn)
						conn.Close()
					}
				}()
				err = call(New("http://"+port.Addr().String(), strings.Repeat("t", 32), nil))
				if connect.CodeOf(err) != connect.CodeUnavailable || context.Cause(t.Context()) != nil {
					t.Errorf("got %v", err)
				}
			})
		}
	}
}
