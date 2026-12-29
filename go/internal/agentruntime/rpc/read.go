package rpc

import (
	"context"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/redact"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	mostSnapshots = 64
	// snapshotBytes ends a reply with snapshots. The rest is asked for again.
	snapshotBytes = 8 << 20
)

func (s *Service) GetView(ctx context.Context, m *agentruntimev1.GetViewRequest) (*agentruntimev1.GetViewResponse, error) {
	out := &agentruntimev1.GetViewResponse{}
	if m.GetTurnId() == "" && len(m.GetSnapshotIds()) == 0 {
		return nil, refuse(connect.CodeInvalidArgument, "turn_id is required")
	}
	if m.GetTurnId() != "" {
		if m.GetVisibility() != "owner" && m.GetVisibility() != "visitor" {
			return nil, refuse(connect.CodeInvalidArgument, "unknown visibility %q", m.GetVisibility())
		}
		view, err := s.view(ctx, m)
		if err != nil {
			return nil, s.failed(ctx, "the turn could not be read", err)
		}
		out = view
		if m.GetPrepareTraceSnapshot() && s.Traces != nil {
			s.Traces.Prepare(m.GetTurnId())
		}
	}
	if ids := m.GetSnapshotIds(); len(ids) > 0 {
		if len(ids) > mostSnapshots || m.GetSnapshotUserId() == "" {
			return nil, refuse(connect.CodeInvalidArgument, "too many snapshots, or no user")
		}
		found, looked, err := s.Snapshots.Read(ctx, m.GetSnapshotUserId(), ids, snapshotBytes)
		if err != nil {
			return nil, s.failed(ctx, "the snapshots could not be read", err)
		}
		for _, id := range ids[:looked] {
			out.Snapshots = append(out.Snapshots, &agentruntimev1.ContextSnapshot{AssistantMessageId: id, SnapshotJson: found[id]})
		}
		out.RemainingSnapshotIds = ids[looked:]
	}
	return out, nil
}

func (s *Service) view(ctx context.Context, m *agentruntimev1.GetViewRequest) (*agentruntimev1.GetViewResponse, error) {
	turn, who := m.GetTurnId(), m.GetVisibility()
	saved, err := s.Ledger.Inspect(ctx, turn, engine.StatePart)
	if err != nil || saved == nil {
		return &agentruntimev1.GetViewResponse{}, err
	}
	shown, open, err := engine.Describe(saved.Parts[engine.StatePart])
	if err != nil {
		return nil, err
	}
	view := s.Views.Read(turn, who, m.GetAfterViewSeq())
	if view == nil && saved.Worker != "" {
		view = s.Peers.Ask(ctx, saved.Worker, turn, who, m.GetAfterViewSeq())
	}
	if view == nil {
		// Nobody numbers the changes of a turn that runs nowhere.
		view = &agentruntimev1.GetViewResponse{Found: true, Epoch: saved.Epoch}
		if state.Phase(saved.Phase) == state.Running {
			// A worker just took it, and has yet to save that the wait is over.
			shown.Set("status", string(state.Running))
		}
		public := any(shown)
		if who != "owner" {
			public = redact.Redact(shown)
		}
		view.ViewJson = string(js.Stringify(public))
	}
	switch phase := state.Phase(saved.Phase); phase {
	case state.Parking:
		view.Phase = string(state.Running)
	default:
		view.Phase = string(phase)
	}
	if view.Steers, err = steers(saved); err != nil {
		return nil, err
	}
	if who == "owner" {
		view.Dispatches = open
	}
	return view, nil
}

func steers(view *state.View) (out []*agentruntimev1.Steer, err error) {
	for _, one := range view.Steers {
		m := &agentruntimev1.SignalRequest{}
		if err = proto.Unmarshal(one.Body, m); err != nil {
			return nil, err
		}
		if steer := m.GetSteer(); steer != nil {
			out = append(out, steer)
		}
	}
	return out, nil
}
