package gateway

import (
	"context"
	"errors"
	"slices"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/agent/bridge"
	"github.com/lobehub/lobehub/go/agent/device"
)

func (s *Server) configurePeers() error {
	secrets := []string{s.cfg.ServiceToken, s.cfg.JWTSecret, s.cfg.AdminToken, s.cfg.ReceiptToken, s.cfg.GrantToken}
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
		device.RegisterRemote(s.ctx, s.mux, s.cfg.ServiceToken, s.devicePeer)
	}
	return nil
}

// There is only one visible publisher. When remote, the operation DO owns
// sequencing and browser replay. A failed bridge must not activate local fanout.
func (s *Server) runRemotePublisher(ctx context.Context, ws *websocket.Conn) {
	ctx, stopWriter := context.WithCancel(ctx)
	defer stopWriter()
	s.forwardPublisher(ctx, ws, s.cfg.AgentBridge.Version, func(init Init) (agentLink, error) {
		stream, err := s.agentPeer.Acquire(init.OperationID, init.UserID, init.StreamID, init.Epoch)
		if err != nil {
			return nil, err
		}
		stream.WatchPublisher(stopWriter)
		return stream, nil
	})
}

type agentLink interface {
	Call(context.Context, string, any, any) error
	Close()
}

func (s *Server) forwardPublisher(ctx context.Context, ws *websocket.Conn, version uint64, acquire func(Init) (agentLink, error)) {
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
			if init.RouteVersion != version || init.AgentAuthority != "" && init.AgentAuthority != "edge" || !init.valid() {
				err = bridge.ErrProtocol
				break
			}
			if s.activateWriter(lease, init.OperationID, func() string {
				stream, err = acquire(init)
				if err != nil || stream.Call(send, "open", init, &reply.viewCursors) != nil || !reply.viewCursors.valid(init.Scope) {
					return "bridge_rejected"
				}
				return ""
			}) != "" {
				err = bridge.ErrProtocol
				break
			}
			seen.open(init)
		case stream != nil && f.Init == nil && (f.Type == "publish" || f.Type == "end") && validID(f.EventID):
			err = stream.Call(send, "batch", []frame{f}, nil)
		default:
			err = bridge.ErrProtocol
		}
		cancel()
		code := ""
		if err != nil {
			code = "bridge_rejected"
			reply = response{Type: "reject", Code: code}
		}
		seen.heard(f, code)
		write, done := context.WithTimeout(ctx, writeTimeout)
		writeErr := wsjson.Write(write, ws, reply)
		done()
		if err != nil || writeErr != nil || f.Type == "end" {
			return
		}
	}
}
