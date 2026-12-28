// Package host calls LobeHub Server.
package host

import (
	"context"
	"crypto/tls"
	"net"
	"net/http"
	"time"

	"connectrpc.com/connect"

	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/loop/v1/loopv1connect"
)

// most is the largest message of either side. Images travel in one.
const most = 64 << 20

// Client implements the host of the engine.
type Client struct {
	host  loopv1connect.HostServiceClient
	token string
	// Called hears of every call that ended, unless it is nil.
	Called func(method string, took time.Duration, err error)
}

func (c *Client) called(method string, started time.Time, err error) {
	if c.Called != nil {
		c.Called(method, time.Since(started), err)
	}
}

// New returns a client for the port of LobeHub Server for internal calls.
func New(url, token string) *Client {
	transport := &http.Transport{
		Proxy:       http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 15 * time.Second}).DialContext,
		// The host serves HTTP/1.1, where every running tool has a connection of
		// its own. Idle ones close early so that calls spread over new replicas.
		TLSNextProto:        map[string]func(string, *tls.Conn) http.RoundTripper{},
		TLSHandshakeTimeout: 5 * time.Second,
		MaxIdleConnsPerHost: 64,
		IdleConnTimeout:     4 * time.Second,
	}
	client := &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return &Client{
		host:  loopv1connect.NewHostServiceClient(client, url, connect.WithReadMaxBytes(most), connect.WithSendMaxBytes(most)),
		token: "Bearer " + token,
	}
}

func (c *Client) authorize(ctx context.Context) context.Context {
	ctx, call := connect.NewClientContext(ctx)
	call.RequestHeader().Set("Authorization", c.token)
	return ctx
}

// ExecuteTool passes on what the host reports until the call has a result.
func (c *Client) ExecuteTool(ctx context.Context, request *loopv1.ExecuteToolRequest, receive func(*loopv1.ExecuteToolEvent) error) (err error) {
	started := time.Now()
	defer func() { c.called("ExecuteTool", started, err) }()
	stream, err := c.host.ExecuteTool(c.authorize(ctx), request)
	if err != nil {
		return err
	}
	defer stream.Close()
	for stream.Receive() {
		if err := receive(stream.Msg()); err != nil {
			return err
		}
	}
	return stream.Err()
}

func (c *Client) OnTurnEvent(ctx context.Context, event *loopv1.TurnEvent) error {
	started := time.Now()
	_, err := c.host.OnTurnEvent(c.authorize(ctx), event)
	c.called("OnTurnEvent", started, err)
	return err
}
