package rpc

import (
	"context"
	"encoding/json"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
)

func (s *Service) Signal(ctx context.Context, r *agentruntimev1.SignalRequest) (*agentruntimev1.SignalResponse, error) {
	out, err := s.send(ctx, r)
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Service) send(ctx context.Context, m *agentruntimev1.SignalRequest) (*agentruntimev1.SignalResponse, error) {
	signal, err := read(m)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	var receipt state.Receipt
	for end := time.Now().Add(s.closing); ; {
		if receipt, err = s.Ledger.Signal(ctx, signal); err != nil {
			return nil, s.failed(ctx, "the signal could not be stored", err)
		}
		// The result of the turn is being stored. After that its conversation
		// is free for the next turn.
		if receipt.Status != state.Closing {
			break
		}
		if time.Now().After(end) {
			return nil, refuse(connect.CodeUnavailable, "the turn is about to end")
		}
		if err = pause(ctx, 50*time.Millisecond); err != nil {
			return nil, err
		}
	}
	out := &agentruntimev1.SignalResponse{AcceptedSeq: receipt.Seq}
	switch receipt.Status {
	case state.Accepted:
		out.Status = agentruntimev1.SignalStatus_SIGNAL_STATUS_ACCEPTED
	case state.Duplicate:
		out.Status = agentruntimev1.SignalStatus_SIGNAL_STATUS_DUPLICATE
	case state.Full:
		out.Status = agentruntimev1.SignalStatus_SIGNAL_STATUS_FULL
	case state.Ended:
		out.Status = agentruntimev1.SignalStatus_SIGNAL_STATUS_TURN_ENDED
	case state.Conflict:
		out.Status = agentruntimev1.SignalStatus_SIGNAL_STATUS_CONFLICT
		found, _ := json.Marshal(map[string]string{"conflict": receipt.Detail})
		out.CurrentJson = string(found)
	case state.Missing:
		return nil, refuse(connect.CodeNotFound, "no execution state exists for the turn")
	}
	if signal.Kind == state.Result && receipt.Status == state.Ended {
		// The host replaces this text by the result.
		found, _ := json.Marshal(map[string]string{"content": engine.UnknownOutcome})
		out.CurrentJson = string(found)
	}
	if signal.Kind == state.Claiming && receipt.Status != state.Conflict {
		out.Grant = receipt.Detail
	}
	return out, nil
}

func whole(route *agentruntimev1.ModelRoute) bool {
	return route.GetProvider() != "" && route.GetModel() != ""
}

// read turns a request into a signal. Whatever the engine could not read must
// be refused here: it cannot refuse a signal once that is stored.
func read(m *agentruntimev1.SignalRequest) (out state.Signal, err error) {
	out = state.Signal{Turn: m.GetTurnId(), ID: m.GetSignalId()}
	if out.Turn == "" || out.ID == "" || len(out.Turn) > mostID || len(out.ID) > mostID {
		return out, errorf("turn_id or signal_id is missing or too long")
	}
	var objects, lists, values []string
	about := true
	switch kind := m.GetKind().(type) {
	case *agentruntimev1.SignalRequest_Stop:
		out.Kind, about = state.Stop, false
	case *agentruntimev1.SignalRequest_SwitchModel:
		next := kind.SwitchModel
		out.Kind, about = state.Switch, false
		if !whole(next.GetRoute()) {
			return out, errorf("the model route is incomplete")
		}
		objects = append(objects, next.GetMaterialsPatchJson(), next.GetRoute().GetCardJson(), next.GetRoute().GetOptionsJson())
		lists = append(lists, next.GetDefinitionsJson())
	case *agentruntimev1.SignalRequest_Steer:
		out.Kind, out.Subject, out.Queued = state.Steer, kind.Steer.GetId(), int(kind.Steer.GetQueued())
		objects = append(objects, kind.Steer.GetMetadataJson())
	case *agentruntimev1.SignalRequest_WithdrawSteer:
		out.Kind, out.Subject = state.Withdraw, kind.WithdrawSteer.GetId()
	case *agentruntimev1.SignalRequest_FinishEarly:
		out.Kind, out.Subject = state.Early, kind.FinishEarly.GetEntryId()
	case *agentruntimev1.SignalRequest_Decision:
		d := kind.Decision
		out.Kind, out.Subject = state.Decision, d.GetToolMessageId()
		if d.GetBatchSize() > 1 {
			out.Batch, out.Size = d.GetResolutionId(), int(d.GetBatchSize())
			if out.Batch == "" {
				return out, errorf("a batch needs a resolution_id")
			}
		}
		switch d.GetKind() {
		case "approve", "reject", "reject_continue", "skip":
		case "answer":
			if d.GetAnswer() == nil {
				return out, errorf("the answer is missing")
			}
		default:
			return out, errorf("unknown decision %q", d.GetKind())
		}
		objects = append(objects, d.GetAnswer().GetStateJson())
		values = append(values, d.GetAnswer().GetErrorJson())
		if d.GetApproval() != nil && d.GetApproval().BlacklistJson != nil {
			values = append(values, d.GetApproval().GetBlacklistJson())
		}
		if next := d.GetPlan(); next != nil {
			if !whole(next.GetRoute()) {
				return out, errorf("the model route is incomplete")
			}
			objects = append(objects, next.GetMaterialsJson(), next.GetLlmExecutorJson())
			lists = append(lists, next.GetToolset().GetDefinitionsJson())
			if next.GetToolset().GetCatalogHash() != "" {
				return out, errorf("a plan brings the manifests of its tools")
			}
			for _, tool := range next.GetToolset().GetTools() {
				if tool.GetIdentifier() == "" || tool.GetManifestJson() == "" {
					return out, errorf("a tool has no identifier or no manifest")
				}
				objects = append(objects, tool.GetManifestJson())
			}
		}
	case *agentruntimev1.SignalRequest_ToolResult:
		result := kind.ToolResult
		out.Kind, out.Subject, out.Grant = state.Result, result.GetDispatchId(), result.GetGrant()
		objects = append(objects, result.GetMaterialsPatchJson(), result.GetMetadataJson())
		values = append(values, result.GetStateJson(), result.GetErrorJson())
	case *agentruntimev1.SignalRequest_ToolInput:
		out.Kind, out.Subject = state.Input, kind.ToolInput.GetDispatchId()
		values = append(values, kind.ToolInput.GetAnswerJson())
	case *agentruntimev1.SignalRequest_ClientReady:
		out.Kind, out.Subject = state.Ready, kind.ClientReady.GetCallId()
		objects = append(objects, kind.ClientReady.GetLlmExecutorJson())
	case *agentruntimev1.SignalRequest_ClaimClientTool:
		out.Kind, out.Subject, out.Client = state.Claiming, kind.ClaimClientTool.GetDispatchId(), kind.ClaimClientTool.GetClientId()
		if out.Client == "" {
			return out, errorf("client_id is missing")
		}
	default:
		return out, errorf("unknown kind of signal")
	}
	if about && out.Subject == "" {
		return out, errorf("the signal does not say what it is about")
	}
	for _, text := range objects {
		if text != "" {
			if err = isObject(text); err != nil {
				return out, err
			}
		}
	}
	for _, text := range lists {
		if text != "" {
			value, err := js.Parse(text)
			if _, ok := js.AsArray(value); err != nil || !ok {
				return out, errorf("definitions_json is not a list")
			}
		}
	}
	for _, text := range values {
		if text != "" {
			if _, err = js.Parse(text); err != nil {
				return out, err
			}
		}
	}
	if out.Body, err = proto.Marshal(m); err != nil {
		return out, err
	}
	// The same decision may come again with a new ID and time, and with a plan
	// that was worked out anew.
	same := proto.CloneOf(m)
	same.SignalId, same.SentAtMs = "", 0
	if d := same.GetDecision(); d != nil {
		d.Plan = nil
	}
	out.Meaning, err = proto.MarshalOptions{Deterministic: true}.Marshal(same)
	return out, err
}
