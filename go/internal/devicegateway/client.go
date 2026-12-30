// Package devicegateway implements the standalone Device Hub and its task-scoped
// Worker transport. A connected device never creates a Worker connection.
package devicegateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
)

// Reasons of a Refusal that say for certain what became of a call.
const (
	// NeverSent answers a probe for a call that no device was ever given.
	NeverSent = "unknown_dispatch"
	// StaleSession and StaleRoute refuse a call before it reaches the device.
	StaleSession = "stale_session"
	StaleRoute   = "stale_route"
	// Invalid refuses a call that no device can take.
	Invalid = "invalid_request"
	// TooLarge refuses a call that no message can carry.
	TooLarge = "too_large"
)

const (
	// WorkerPath is where a worker calls devices.
	WorkerPath = "/internal/v1/device"
	// maxWire is the largest message of a device. The previous gateway had the
	// same limit.
	maxWire = 32 << 20
	// maxRPC is for Workers. Escaping makes the same text longer.
	maxRPC           = 8 * maxWire
	callTimeout      = 30 * time.Second
	handshakeTimeout = 8 * time.Second
)

type Target struct {
	UserID      string `json:"userId"`
	WorkspaceID string `json:"workspaceId,omitempty"`
	DeviceID    string `json:"deviceId"`
}

// CanonicalTarget addresses a device solely by its globally unique canonical ID,
// independent of any user or workspace transport scope.
func CanonicalTarget(deviceID string) Target {
	return Target{DeviceID: deviceID}
}

// DispatchContext carries explicit authorization and execution boundaries for a
// single tool dispatch so canonical single-connection devices never infer space
// or caller identity from the WebSocket transport.
type DispatchContext struct {
	WorkspaceID   string   `json:"workspaceId,omitempty"`
	CallerUserID  string   `json:"callerUserId,omitempty"`
	AllowedRoots  []string `json:"allowedRoots,omitempty"`
	GrantRevision string   `json:"grantRevision,omitempty"`
}

type Info struct {
	Target
	Authority        string          `json:"authority,omitempty"`
	RouteVersion     uint64          `json:"routeVersion,omitempty"`
	Online           bool            `json:"online"`
	SessionEpoch     uint64          `json:"sessionEpoch"`
	Platform         string          `json:"platform,omitempty"`
	Channel          string          `json:"channel,omitempty"`
	ConnectedAt      int64           `json:"connectedAt"`
	CapabilitiesHash string          `json:"capabilitiesHash"`
	Capabilities     json.RawMessage `json:"capabilities,omitempty"`
}

type Request struct {
	Target
	CandidateIDs []string `json:"candidateIds,omitempty"`
	// ClientKinds are the programs that a lookup is for, or empty for any.
	ClientKinds  []string        `json:"clientKinds,omitempty"`
	Authority    string          `json:"authority,omitempty"`
	RouteVersion uint64          `json:"routeVersion,omitempty"`
	SessionEpoch uint64          `json:"sessionEpoch"`
	OperationID  string          `json:"operationId"`
	ToolCallID   string          `json:"toolCallId"`
	ActionID     string          `json:"actionId"`
	DispatchID   string          `json:"dispatchId"`
	ToolName     string          `json:"toolName"`
	Identifier   string          `json:"identifier,omitempty"`
	Arguments    json.RawMessage `json:"arguments,omitempty"`
	DeadlineMS   int64           `json:"deadlineMs"`
	// TimeoutMS is what the device is told. The Go Device Hub tells it the time
	// that is left instead.
	TimeoutMS        int64            `json:"timeoutMs,omitempty"`
	CapabilitiesHash string           `json:"capabilitiesHash,omitempty"`
	DispatchContext  *DispatchContext `json:"dispatchContext,omitempty"`
}

type Result struct {
	Status      string          `json:"status"` // pending, completed, unknown, offline, cancelled
	Result      json.RawMessage `json:"result,omitempty"`
	ProgressSeq uint64          `json:"progressSeq,omitempty"`
	Progress    string          `json:"progress,omitempty"`
}

type packet struct {
	Type    string  `json:"type"`
	Request Request `json:"request"`
}
type response struct {
	Items  []Info `json:"items,omitempty"`
	Info   Info   `json:"info"`
	Result Result `json:"result"`
	Error  string `json:"error,omitempty"`
}

type Client struct {
	BaseURL, ServiceToken string
	// RequestSecret is for the proxy in front of the gateway, see edge.Headers.
	RequestSecret string
	// Transport shows a certificate instead of the token, unless it is nil.
	Transport http.RoundTripper
}

// Lookup finds the connection that gets a call which only programs of the given
// kinds can run. Without kinds any program can. The device is offline when none
// of them is connected.
func (c Client) Lookup(ctx context.Context, t Target, kinds ...string) (Info, error) {
	resp, err := c.call(ctx, "lookup", Request{Target: t, ClientKinds: kinds})
	if err == nil && resp.Info.Authority == "edge" && !serves(resp.Info.Channel, kinds) {
		// A Worker from before it knew of kinds names the first of all programs.
		return Info{Target: t}, nil
	}
	return resp.Info, err
}

func (c Client) Dispatch(ctx context.Context, r Request) (Result, error) {
	return c.action(ctx, "dispatch", r)
}
func (c Client) Probe(ctx context.Context, r Request) (Result, error) {
	return c.action(ctx, "probe", r.binding())
}
func (c Client) Cancel(ctx context.Context, r Request) (Result, error) {
	return c.action(ctx, "cancel", r.binding())
}

// Refusal is what a gateway answered instead of doing something.
type Refusal struct{ Kind, Reason string }

func (r *Refusal) Error() string {
	return "device gateway rejected " + r.Kind + ": " + r.Reason
}

// Control requests carry the frozen identity only, never another copy of
// executable input, provider settings or a delegated prompt.
func (r Request) binding() Request {
	return Request{Target: r.Target, Authority: r.Authority, RouteVersion: r.RouteVersion, SessionEpoch: r.SessionEpoch, OperationID: r.OperationID, ToolCallID: r.ToolCallID, ActionID: r.ActionID, DispatchID: r.DispatchID}
}

func (r Request) ProbePayload() any { return r.binding() }
func (c Client) action(ctx context.Context, kind string, r Request) (Result, error) {
	resp, err := c.call(ctx, kind, r)
	if err != nil {
		return Result{Status: "unknown"}, err
	}
	return resp.Result, nil
}

// No transport-level replay. A lost response to a paid or stateful action is
// queried by its original dispatch ID. Closing the call never closes the device.
func (c Client) call(ctx context.Context, kind string, r Request) (response, error) {
	var out response
	u, err := url.Parse(c.BaseURL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || c.Transport == nil && len(c.ServiceToken) < 32 ||
		(u.Scheme != "http" && u.Scheme != "https" && u.Scheme != "ws" && u.Scheme != "wss") {
		return out, errors.New("invalid device gateway configuration")
	}
	u.Path = strings.TrimSuffix(u.Path, "/") + WorkerPath
	start, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	ws, _, err := websocket.Dial(start, u.String(), &websocket.DialOptions{
		HTTPHeader: bridge.Headers(c.ServiceToken, c.RequestSecret),
		HTTPClient: &http.Client{Transport: c.Transport, CheckRedirect: noRedirect},
	})
	if err != nil {
		return out, fmt.Errorf("connect device gateway: %w", err)
	}
	defer ws.CloseNow()
	ws.SetReadLimit(maxRPC)
	raw, err := bridge.Encode(packet{kind, r})
	if err != nil {
		return out, err
	}
	if err := ws.Write(start, websocket.MessageText, raw); err != nil {
		return out, err
	}
	read, stop := context.WithTimeout(ctx, callTimeout+handshakeTimeout)
	defer stop()
	if err := wsjson.Read(read, ws, &out); err != nil {
		return out, err
	}
	if out.Error != "" {
		return out, &Refusal{kind, out.Error}
	}
	if kind == "lookup" && out.Info.Target != r.Target || kind != "lookup" && kind != "lookup_many" && out.Result.Status == "" {
		return out, errors.New("device gateway reply mismatch")
	}
	return out, nil
}

func noRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func validID(id string) bool {
	return len(id) > 0 && len(id) <= 256 && !strings.ContainsAny(id, "\x00\r\t\n ")
}
func (t Target) canonical() bool {
	return t.UserID == "" && t.WorkspaceID == ""
}
func (t Target) valid() bool {
	if t.canonical() {
		return validID(t.DeviceID)
	}
	return validID(t.DeviceID) && validID(t.UserID) && (t.WorkspaceID == "" || validID(t.WorkspaceID))
}
func (r Request) valid() bool {
	return r.Target.valid() && r.SessionEpoch > 0 && r.named()
}
func (r Request) named() bool {
	return validID(r.ActionID) && validID(r.DispatchID) && validID(r.OperationID) && validID(r.ToolCallID)
}

// answers reports whether a journal entry is the one a probe or cancel names.
// Without a session it asks for the call wherever it went: a Worker that takes
// a turn over does not know which session its predecessor used.
func (r Request) answers(rec record) bool {
	return rec.ActionID == r.ActionID && (r.SessionEpoch == 0 ||
		rec.SessionEpoch == r.SessionEpoch && max(1, rec.RouteVersion) == max(1, r.RouteVersion))
}
