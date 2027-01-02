package agentgateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
)

// Init binds one dedicated Worker socket to one operation and ownership epoch.
// Keep StreamID unchanged when resuming a failed connection in the same epoch.
type Init struct {
	AgentAuthority string `json:"agentAuthority,omitempty"`
	OperationID    string `json:"operationId"`
	StreamID       string `json:"streamId"`
	Epoch          uint64 `json:"epoch"`
	UserID         string `json:"userId"`
	AgentID        string `json:"agentId,omitempty"`
	TopicID        string `json:"topicId,omitempty"`
	// What else a page needs to tell a run of its conversation from one inside
	// it.
	ThreadID          string `json:"threadId,omitempty"`
	GroupID           string `json:"groupId,omitempty"`
	ParentOperationID string `json:"parentOperationId,omitempty"`
	Scope             string `json:"scope,omitempty"`
	RouteVersion      uint64 `json:"routeVersion,omitempty"`
}

type frame struct {
	Type    string          `json:"type"`
	Init    *Init           `json:"init,omitempty"`
	EventID string          `json:"eventId,omitempty"`
	Event   json.RawMessage `json:"event,omitempty"`
	// More says that the next frame is on its way, so that they can go to the
	// edge together. The edge never sees it, and an older gateway ignores it.
	More bool `json:"more,omitempty"`
}

type viewCursors struct {
	OwnerViewSeq  uint64 `json:"ownerViewSeq,omitempty"`
	PublicViewSeq uint64 `json:"publicViewSeq,omitempty"`
}

func (c viewCursors) valid(scope string) bool {
	return c.OwnerViewSeq <= 1<<53-1 && c.PublicViewSeq <= 1<<53-1 && (scope != "visitor" || c.OwnerViewSeq == 0)
}

type response struct {
	viewCursors
	Type    string `json:"type"`
	EventID string `json:"eventId,omitempty"`
	Code    string `json:"code,omitempty"`
}

// ErrRejected marks an explicit refusal. Repeating the same event cannot help.
var ErrRejected = errors.New("gateway rejected")

// TooLarge refuses an event that no frame can carry. It was not sent, and the
// connection can go on.
const TooLarge = "too_large"

// Rejection is an ErrRejected with the reason.
type Rejection struct{ Frame, Code string }

func (r *Rejection) Error() string { return fmt.Sprintf("%v %s: %s", ErrRejected, r.Frame, r.Code) }

func (r *Rejection) Is(target error) bool { return target == ErrRejected }

// Lost tells that this publisher has nothing more to say: a later owner took
// over, or the operation has ended.
func (r *Rejection) Lost() bool {
	switch r.Code {
	case "stale_publisher", "identity_conflict", "already_ended", "event_conflict":
		return true
	}
	return false
}

type Publisher struct {
	mu   sync.Mutex
	ws   *websocket.Conn
	open viewCursors
}

// ViewCursors returns the immutable accepted watermarks at Open for this
// epoch. Public means workspace on owner turns and visitor on share turns.
// Empty or older peers yield zero. Neither cursor is a browser replay ID.
func (p *Publisher) ViewCursors() (owner, public uint64) {
	return p.open.OwnerViewSeq, p.open.PublicViewSeq
}

// Open accepts a configured gateway base URL and the secret for the proxy in
// front of it, if any. The browser endpoint and the
// Worker's endpoint never share a credential. Redirects are disallowed. The
// token is empty when transport shows a certificate instead, else that is nil.
func Open(ctx context.Context, baseURL, serviceToken, requestSecret string, transport http.RoundTripper, init Init) (*Publisher, error) {
	u, err := url.Parse(baseURL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" ||
		(u.Scheme != "ws" && u.Scheme != "wss" && u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("invalid gateway base URL")
	}
	u.Path = strings.TrimRight(u.Path, "/") + publishPath
	dialCtx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	ws, _, err := websocket.Dial(dialCtx, u.String(), &websocket.DialOptions{
		HTTPHeader: bridge.Headers(serviceToken, requestSecret),
		HTTPClient: &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	})
	if err != nil {
		return nil, fmt.Errorf("connect gateway: %w", err)
	}
	ws.SetReadLimit(4096)
	p := &Publisher{ws: ws}
	if err = p.exchange(dialCtx, frame{Type: "open", Init: &init}); err != nil {
		_ = p.Close()
		return nil, err
	}
	return p, nil
}

// MostTogether is how many events the edge takes at once.
const MostTogether = 64

// Event is one that a worker publishes.
type Event struct {
	ID   string
	Body json.RawMessage
	// End says that nothing follows, and that TurnStore has the result.
	End bool
}

func (e Event) frame() frame {
	f := frame{Type: "publish", EventID: e.ID, Event: e.Body}
	if e.End {
		f.Type = "end"
	}
	return f
}

// Publish acknowledges receipt in the gateway's live replay window. An
// uncertain reply can be retried with the exact same event ID and payload.
func (p *Publisher) Publish(ctx context.Context, eventID string, event json.RawMessage) error {
	return p.exchange(ctx, Event{ID: eventID, Body: event}.frame())
}

// End sends the terminal event only after TurnStore committed the result.
func (p *Publisher) End(ctx context.Context, eventID string, event json.RawMessage) error {
	return p.exchange(ctx, Event{ID: eventID, Body: event, End: true}.frame())
}

// Send publishes events one after another without waiting for the answers, so
// that a gateway can pass them on together. It calls taken for each that the
// gateway has, in order, and stops without an error when that says no. Patience
// is how long the gateway may need for one of them: an older gateway takes them
// one by one, and the last has to wait for all others.
//
// After an error the rest may have arrived or not, and can be sent again. When
// an event is TooLarge, those before it have arrived and the connection can go
// on. After any other error it cannot.
func (p *Publisher) Send(ctx context.Context, patience time.Duration, events []Event, taken func() bool) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	var (
		frames   []frame
		raws     [][]byte
		tooLarge error
	)
	for n, event := range events {
		f := event.frame()
		f.More = n < len(events)-1
		raw, err := encodeFrame(f)
		if errors.Is(err, ErrRejected) {
			tooLarge = err
			break
		}
		if err != nil {
			return err
		}
		frames, raws = append(frames, f), append(raws, raw)
	}
	if last := len(frames) - 1; tooLarge != nil && last >= 0 {
		frames[last].More = false
		raw, err := encodeFrame(frames[last])
		if err != nil {
			return err
		}
		raws[last] = raw
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// While it writes, the answers have to be read: an older gateway does not
	// read on before it has answered.
	written := make(chan struct{})
	go func() {
		defer close(written)
		for _, raw := range raws {
			if p.ws.Write(ctx, websocket.MessageText, raw) != nil {
				// The connection is gone, and reading says why.
				return
			}
		}
	}()
	defer func() { cancel(); <-written }()
	for _, f := range frames {
		wait, done := context.WithTimeout(ctx, patience)
		_, err := p.answer(wait, f)
		done()
		if err != nil {
			return err
		}
		if !taken() {
			return nil
		}
	}
	return tooLarge
}

func encodeFrame(f frame) ([]byte, error) {
	// As it is, or a sender could not tell whether an event fits.
	raw, err := bridge.Encode(f)
	if err != nil {
		return nil, fmt.Errorf("gateway send: %w", err)
	}
	if len(raw) > maxFrameSize {
		return nil, &Rejection{f.Type, TooLarge}
	}
	return raw, nil
}

func (p *Publisher) exchange(ctx context.Context, f frame) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	raw, err := encodeFrame(f)
	if err != nil {
		return err
	}
	if err := p.ws.Write(ctx, websocket.MessageText, raw); err != nil {
		return fmt.Errorf("gateway send: %w", err)
	}
	reply, err := p.answer(ctx, f)
	if err != nil {
		return err
	}
	if f.Type == "open" {
		if !reply.viewCursors.valid(f.Init.Scope) {
			return errors.New("gateway cursor mismatch")
		}
		p.open = reply.viewCursors
	}
	return nil
}

// answer reads what the gateway says to a frame. Answers come in the order of
// the frames.
func (p *Publisher) answer(ctx context.Context, f frame) (reply response, err error) {
	if err := wsjson.Read(ctx, p.ws, &reply); err != nil {
		return reply, fmt.Errorf("gateway receive: %w", err)
	}
	if reply.Type == "reject" {
		return reply, &Rejection{f.Type, reply.Code}
	}
	if reply.Type != "ack" || reply.EventID != f.EventID {
		return reply, errors.New("gateway reply mismatch")
	}
	return reply, nil
}

// Close releases this dedicated socket. Dropping the socket does not end
// an operation, and never causes automatic execution or settlement.
func (p *Publisher) Close() error { return p.ws.CloseNow() }

func (s *Server) runPublisher(ctx context.Context, ws *websocket.Conn) {
	if s.agentPeer != nil {
		s.runRemotePublisher(ctx, ws)
		return
	}
	ws.SetReadLimit(maxFrameSize)
	ctx, stop := context.WithCancel(ctx)
	lease := &writerLease{stop: stop}
	defer s.releaseWriter(lease)
	var init *Init
	if s.cluster != nil {
		lease.nonce = rand.Text()
	}
	defer func() {
		if init == nil {
			return
		}
		if s.cluster != nil {
			s.cluster.release(ctx, init.OperationID, lease.nonce)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if op := s.ops[init.OperationID]; op != nil && op.publisher == ws {
			op.publisher = nil
			op.expires = time.Now().Add(retention)
		}
	}()
	seen := broadcast{authority: "go"}
	defer seen.over()
	for {
		deadline := publisherIdle
		if init == nil {
			deadline = writeTimeout
		}
		readCtx, cancel := context.WithTimeout(ctx, deadline)
		var f frame
		err := wsjson.Read(readCtx, ws, &f)
		cancel()
		if err != nil {
			return
		}
		var code string
		reply := response{Type: "ack", EventID: f.EventID}
		switch {
		case init == nil && f.Type == "open" && f.Init != nil && f.EventID == "" && f.Event == nil:
			if f.Init.RouteVersion == 0 {
				f.Init.RouteVersion = 1
			}
			if f.Init.RouteVersion != s.cfg.AgentRouteVersion || f.Init.AgentAuthority != "" && f.Init.AgentAuthority != "go" {
				code = "stale_route"
				break
			}
			code = s.activateWriter(lease, f.Init.OperationID, func() string {
				if s.cluster != nil {
					return s.cluster.open(ctx, *f.Init, lease.nonce, &reply.viewCursors)
				}
				return s.open(ws, *f.Init, &reply.viewCursors)
			})
			if code == "" {
				init = f.Init
				seen.open(*init)
			}
		case init != nil && (f.Type == "publish" || f.Type == "end") && f.Init == nil:
			if s.cluster != nil {
				code = s.cluster.publish(ctx, *init, f, lease.nonce)
			} else {
				code = s.publish(ws, *init, f)
			}
		default:
			code = "unexpected_frame"
		}
		seen.heard(f, code, nil)
		if code != "" {
			reply = response{Type: "reject", Code: code}
		}
		writeCtx, cancel := context.WithTimeout(ctx, writeTimeout)
		err = wsjson.Write(writeCtx, ws, reply)
		cancel()
		if err != nil || code != "" || f.Type == "end" {
			return
		}
	}
}
