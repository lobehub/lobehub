// Package host calls LobeHub Server.
package host

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"syscall"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

// most is the largest message of either side. Images travel in one.
const most = 64 << 20

// silence is how long a relayed call may bring nothing. The host has something to
// say every 15 seconds, however long the device thinks. A process that hangs
// keeps its connection open and never does.
const silence = time.Minute

// Client implements the host of the engine.
type Client struct {
	host agentruntimev1connect.HostServiceClient
	// authorization is empty where the certificate says who calls.
	authorization string
	silence       time.Duration
	// Called hears of every call that ended, unless it is nil.
	Called func(method string, took time.Duration, err error)
}

func (c *Client) called(method string, started time.Time, err error) {
	if c.Called != nil {
		c.Called(method, time.Since(started), err)
	}
}

// New returns a client for the port of LobeHub Server for internal calls. It
// shows the certificate, if there is one, to an address that begins with
// https://, and the token to any other.
func New(url, token string, certificate *mtls.Certificate) *Client {
	settings := &http.Transport{
		Proxy:       http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 15 * time.Second}).DialContext,
		// The host serves HTTP/1.1, where every running tool has a connection of
		// its own. Idle ones close early so that calls spread over new replicas.
		TLSNextProto:        map[string]func(string, *tls.Conn) http.RoundTripper{},
		TLSHandshakeTimeout: 5 * time.Second,
		MaxIdleConnsPerHost: 64,
		IdleConnTimeout:     shutdown.KeepIdle,
	}
	c := &Client{authorization: "Bearer " + token, silence: silence}
	var transport http.RoundTripper = settings
	if certificate.ShownTo(url) {
		c.authorization, transport = "", certificate.TransportLike(settings)
	}
	client := &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	c.host = agentruntimev1connect.NewHostServiceClient(client, url, connect.WithReadMaxBytes(most), connect.WithSendMaxBytes(most))
	return c
}

func (c *Client) authorize(ctx context.Context) context.Context {
	ctx, call := connect.NewClientContext(ctx)
	if c.authorization != "" {
		call.RequestHeader().Set("Authorization", c.authorization)
	}
	return ctx
}

// gone makes a connection that the host reset the same as one that it does not
// take. The library reads it as a call that this side canceled.
func gone(err error) error {
	if errors.Is(err, syscall.ECONNRESET) || errors.Is(err, syscall.EPIPE) {
		var known *connect.Error
		if errors.As(err, &known) {
			err = known.Unwrap()
		}
		return connect.NewError(connect.CodeUnavailable, err)
	}
	return err
}

// ExecuteTool passes on what the host reports until the call has a result.
func (c *Client) ExecuteTool(ctx context.Context, request *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) (err error) {
	started := time.Now()
	defer func() {
		err = gone(err)
		c.called("ExecuteTool", started, err)
	}()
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

// RelayModelCall passes on what a device of the user answers. The host has the
// device stop when ctx ends.
func (c *Client) RelayModelCall(ctx context.Context, request *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) (err error) {
	started := time.Now()
	defer func() {
		err = gone(err)
		c.called("RelayModelCall", started, err)
	}()
	ctx, hangUp := context.WithCancelCause(ctx)
	defer hangUp(nil)
	silent := connect.NewError(connect.CodeUnavailable, errors.New("the host fell silent"))
	quiet := time.AfterFunc(c.silence, func() { hangUp(silent) })
	defer quiet.Stop()
	stream, err := c.host.RelayModelCall(c.authorize(ctx), request)
	if err == nil {
		defer stream.Close()
		for stream.Receive() {
			quiet.Stop()
			if err := receive(stream.Msg()); err != nil {
				return err
			}
			quiet.Reset(c.silence)
		}
		err = stream.Err()
	}
	if err != nil && context.Cause(ctx) == error(silent) {
		return silent
	}
	return err
}

func (c *Client) OnTurnEvent(ctx context.Context, event *agentruntimev1.TurnEvent) error {
	started := time.Now()
	_, err := c.host.OnTurnEvent(c.authorize(ctx), event)
	err = gone(err)
	c.called("OnTurnEvent", started, err)
	return err
}
