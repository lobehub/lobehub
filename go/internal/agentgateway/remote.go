package agentgateway

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/observe"
)

func (s *Server) configurePeers() error {
	secrets := s.cfg.secrets()
	makePool := func(role string, cfg *bridge.Config) (*bridge.Pool, error) {
		if cfg == nil {
			return nil, nil
		}
		if cfg.Role != role || slices.Contains(secrets, cfg.Token) {
			return nil, errors.New("invalid bridge role or reused credential")
		}
		secrets = append(secrets, cfg.Token)
		return bridge.New(*cfg)
	}
	var err error
	s.agentPeer, err = makePool("agent", s.cfg.AgentBridge)
	if err != nil {
		return err
	}
	s.devicePeer, err = makePool("device", s.cfg.DeviceBridge)
	if err != nil {
		return err
	}
	if s.devicePeer != nil {
		if s.cfg.ReceiptToken != "" || s.cfg.GrantToken != "" {
			return errors.New("choose one device authority per route")
		}
		devicegateway.RegisterRemote(s.ctx, s.internal, s.devicePeer)
	}
	return nil
}

// slowOpen is how long a worker waits for a run to open before it asks again.
const slowOpen = 2 * time.Second

// There is only one visible publisher. When remote, the operation DO owns
// sequencing and browser replay. A failed bridge must not activate local fanout.
func (s *Server) runRemotePublisher(ctx context.Context, ws *websocket.Conn) {
	s.forwardPublisher(ctx, ws, s.cfg.AgentBridge.Version, func(init Init, stop context.CancelFunc) (agentLink, error) {
		stream, err := s.agentPeer.Acquire(init.OperationID, init.UserID, init.StreamID, init.Epoch)
		if err != nil {
			return nil, err
		}
		stream.WatchPublisher(stop)
		return stream, nil
	})
}

type agentLink interface {
	Call(context.Context, string, any, any) error
	Close()
	// Connecting is the part of the calls before there was a connection.
	Connecting() time.Duration
}

type acquireLink func(Init, context.CancelFunc) (agentLink, error)

// edgeOpen is one opening of a run at the edge. The worker that asked for it may have given up
// before the edge answers, and asks again: the opening goes on and belongs to whoever asked last.
type edgeOpen struct {
	init Init
	done chan struct{}
	// Protected by Server.mu until done closes, final afterwards. Last is whoever asked last.
	joined int
	last   *writerLease
	// Set before done closes.
	link    agentLink
	cursors viewCursors
	failure error
}

// refused is a reason of this gateway. The peer was not asked.
type refused string

func (r refused) Error() string { return string(r) }

// bridgeReason names a failure for the log. A worker is only told that the bridge refused.
func bridgeReason(err error) string {
	var own refused
	var rejection *bridge.Rejection
	switch {
	case errors.As(err, &own):
		return string(own)
	case errors.As(err, &rejection) && validID(rejection.Code):
		return rejection.Code
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, bridge.ErrAuth):
		return "unauthorized"
	case errors.Is(err, bridge.ErrTooLarge):
		return TooLarge
	case errors.Is(err, bridge.ErrBusy):
		return "busy"
	case errors.Is(err, bridge.ErrUnavailable):
		return "unavailable"
	}
	return "incompatible"
}

// openEdge opens a run at the edge, or waits for the same opening when that goes on already. It
// returns nothing when another connection took it over.
func (s *Server) openEdge(ctx context.Context, lease *writerLease, init Init, acquire acquireLink) (*edgeOpen, error) {
	if s.joinOpening(lease, init) {
		// Not longer than the time that the first one has.
		<-lease.edge.done
	} else if err := s.beginEdge(ctx, lease, init, acquire); err != nil {
		return nil, err
	}
	edge := lease.edge
	if edge.failure != nil {
		return nil, edge.failure
	}
	if edge.last != lease {
		return nil, nil
	}
	return edge, nil
}

func (s *Server) beginEdge(ctx context.Context, lease *writerLease, init Init, acquire acquireLink) error {
	edge := &edgeOpen{init: init, last: lease, done: make(chan struct{})}
	lease.edge = edge
	began := time.Now()
	code := s.activateWriter(lease, init.OperationID, func() string {
		edge.link, edge.failure = acquire(init, func() { s.stopEdge(init.OperationID, edge) })
		if edge.failure == nil {
			edge.failure = edge.link.Call(ctx, "open", init, &edge.cursors)
		}
		if edge.failure == nil && !edge.cursors.valid(init.Scope) {
			edge.failure = fmt.Errorf("%w: cursors", bridge.ErrProtocol)
		}
		if edge.failure != nil {
			return bridgeReason(edge.failure)
		}
		return ""
	})
	if code != "" && edge.failure == nil {
		edge.failure = refused(code)
	}
	// After activateWriter, which decides who gets it.
	close(edge.done)
	edge.log(time.Since(began))
	if edge.failure != nil && edge.link != nil {
		edge.link.Close()
	}
	return edge.failure
}

// log says why a run did not open, or that it took longer than a worker waits.
func (edge *edgeOpen) log(took time.Duration) {
	if edge.failure == nil && took < slowOpen {
		return
	}
	line := []any{
		observe.OperationID, edge.init.OperationID, "epoch", edge.init.Epoch, "authority", "edge",
		"ms", took.Milliseconds(), "joined", edge.joined,
	}
	if edge.link != nil {
		line = append(line, "connectMs", edge.link.Connecting().Milliseconds())
	}
	if edge.failure == nil {
		slog.Warn("a run opened slowly", line...)
		return
	}
	step := "admit"
	var at *bridge.StepError
	if errors.As(edge.failure, &at) {
		step = at.Step
	}
	slog.Warn("a worker may not publish a run", append(line, "code", bridgeReason(edge.failure), "step", step, "error", edge.failure)...)
}

func (s *Server) forwardPublisher(ctx context.Context, ws *websocket.Conn, version uint64, acquire acquireLink) {
	ws.SetReadLimit(maxFrameSize)
	ctx, stopWriter := context.WithCancel(ctx)
	lease := &writerLease{stop: stopWriter}
	defer s.releaseWriter(lease)
	var stream agentLink
	defer func() {
		if stream != nil {
			stream.Close()
		}
	}()
	seen := broadcast{authority: "edge"}
	defer seen.over()
	for {
		wait := publisherIdle
		if stream == nil {
			wait = writeTimeout
		}
		read, stop := context.WithTimeout(ctx, wait)
		var f frame
		err := wsjson.Read(read, ws, &f)
		stop()
		if err != nil {
			return
		}
		send, cancel := context.WithTimeout(ctx, writeTimeout)
		reply := response{Type: "ack", EventID: f.EventID}
		switch {
		case stream == nil && f.Type == "open" && f.Init != nil && f.EventID == "" && f.Event == nil:
			init := *f.Init
			if init.RouteVersion == 0 {
				init.RouteVersion = 1
			}
			switch {
			case init.RouteVersion != version || init.AgentAuthority != "" && init.AgentAuthority != "edge":
				err = refused("stale_route")
			case !init.valid():
				err = refused("invalid_init")
			}
			if err != nil {
				seen.heard(f, bridgeReason(err), err)
				break
			}
			var edge *edgeOpen
			edge, err = s.openEdge(send, lease, init, acquire)
			if err == nil && edge == nil {
				cancel()
				return
			}
			if err == nil {
				stream, reply.viewCursors = edge.link, edge.cursors
				seen.open(init)
			}
		case stream != nil && f.Init == nil && (f.Type == "publish" || f.Type == "end") && validID(f.EventID):
			if err = stream.Call(send, "batch", []frame{f}, nil); err != nil {
				seen.heard(f, bridgeReason(err), err)
			} else {
				seen.heard(f, "", nil)
			}
		default:
			err = refused("unexpected_frame")
			seen.heard(f, bridgeReason(err), err)
		}
		cancel()
		if err != nil {
			reply = response{Type: "reject", Code: "bridge_rejected"}
		}
		write, done := context.WithTimeout(ctx, writeTimeout)
		writeErr := wsjson.Write(write, ws, reply)
		done()
		if err != nil || writeErr != nil || f.Type == "end" {
			return
		}
	}
}
