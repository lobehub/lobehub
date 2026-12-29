// Package rpc offers the engine to LobeHub Server: it takes turns and
// signals in, answers what is going on, and calls the server back.
package rpc

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"connectrpc.com/connect"
	"golang.org/x/sync/singleflight"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/metrics"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/tracing"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// Traces keeps the diagnostic record of turns. nil records nothing.
type Traces interface {
	// Prepare uploads what a running turn recorded so far.
	Prepare(turn string)
	Attach(ctx context.Context, turn, event, result string) error
	Purge(ctx context.Context, turn string) error
}

// Views reads the turns that run in this process.
type Views interface {
	Read(turn, visibility string, after uint64) *agentruntimev1.GetViewResponse
}

type Config struct {
	Ledger    *state.Ledger
	Engine    *engine.Engine
	Views     Views
	Peers     *Peers
	Snapshots *Snapshots
	Traces    Traces
	// MostStart is the largest request that starts a turn, in bytes. LobeHub
	// Server has the same limit.
	MostStart int
	Log       *slog.Logger
	// Metrics counts what is asked for, unless it is nil.
	Metrics *metrics.Metrics
}

// MostStart is the default for the size of a request that starts a turn. The
// longest conversations need a few MiB for each of the context and what it is
// made from.
const MostStart = 128 << 20

type Service struct {
	Config
	// closing is how long a signal waits for a result that is being stored.
	closing time.Duration
	// starting has the turns that are being stored, by ID.
	starting singleflight.Group
}

func New(c Config) *Service {
	if c.MostStart == 0 {
		c.MostStart = MostStart
	}
	if c.Log == nil {
		c.Log = slog.Default()
	}
	return &Service{Config: c, closing: 5 * time.Second}
}

// Register adds the RPCs to a server, which lets in whom Access allows.
func (s *Service) Register(mux *http.ServeMux) {
	path, handler := agentruntimev1connect.NewTurnServiceHandler(s, connect.WithReadMaxBytes(s.MostStart))
	mux.Handle(path, fewLarge(handler))
}

func refuse(code connect.Code, format string, args ...any) error {
	return connect.NewError(code, fmt.Errorf(format, args...))
}

// failed is an error of our own storage, which may work the next time.
func (s *Service) failed(ctx context.Context, what string, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	s.Log.Error(what, "error", err)
	return connect.NewError(connect.CodeUnavailable, errors.New(what))
}

const (
	mostID = 256
	// storing is how long it may take to store a turn. It is far less than the
	// time after which a turn without a state is forgotten.
	storing = 2 * time.Minute
)

func (s *Service) Start(ctx context.Context, start *agentruntimev1.StartRequest) (*agentruntimev1.StartResponse, error) {
	reply, err := s.start(ctx, start)
	outcome := "accepted"
	switch code := connect.CodeOf(err); {
	case err == nil && reply.GetNeedCatalog():
		// LobeHub asks again at once, with the catalog.
		return reply, nil
	case err == nil && reply.GetDuplicate():
		outcome = "duplicate"
	case err == nil:
	case errors.Is(err, state.ErrFull):
		outcome = "full"
	case code == connect.CodeUnavailable, ctx.Err() != nil:
		outcome = "failed"
	default:
		outcome = "refused"
	}
	s.Metrics.Started(outcome)
	line := []any{observe.OperationID, start.GetTurnId(), "outcome", outcome, "trigger", start.GetScope().GetTrigger()}
	if err != nil {
		s.Log.Warn("a turn was not taken in", append(line, "error", err)...)
	} else {
		s.Log.Info("a turn was taken in", append(line, "model", start.GetRoute().GetModel(), "provider", start.GetRoute().GetProvider())...)
	}
	return reply, err
}

func (s *Service) start(ctx context.Context, start *agentruntimev1.StartRequest) (*agentruntimev1.StartResponse, error) {
	scope := start.GetScope()
	switch {
	case start.GetTurnId() == "" || len(start.GetTurnId()) > mostID:
		return nil, refuse(connect.CodeInvalidArgument, "turn_id is missing or too long")
	case scope.GetUserId() == "" || scope.GetTopicId() == "" || scope.GetAgentId() == "":
		return nil, refuse(connect.CodeInvalidArgument, "the scope is incomplete")
	case start.GetRoute().GetProvider() == "" || start.GetRoute().GetModel() == "":
		return nil, refuse(connect.CodeInvalidArgument, "the model route is incomplete")
	case len(start.GetFeatures()) > 0:
		return nil, refuse(connect.CodeFailedPrecondition, "unknown feature %q", start.GetFeatures()[0])
	}
	need, err := s.catalog(ctx, start.GetToolset())
	if err != nil {
		return nil, err
	}
	if need {
		return &agentruntimev1.StartResponse{NeedCatalog: true}, nil
	}
	head, content, err := engine.Divide(start)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	request := state.Request{
		Turn: start.GetTurnId(), Owner: engine.Owner(scope), Group: engine.Group(scope), Catalog: start.GetToolset().GetCatalogHash(),
		Start: head, Content: content,
	}
	// A caller that hangs up asks again. What was begun is completed all the same,
	// so that it then learns that the turn is there.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storing)
	defer cancel()
	stored, err, _ := s.starting.Do(request.Owner+"\x00"+request.Turn, func() (any, error) { return s.Ledger.Start(ctx, request) })
	duplicate, _ := stored.(bool)
	switch {
	case errors.Is(err, state.ErrOwner):
		return nil, refuse(connect.CodeAlreadyExists, "the turn belongs to another conversation")
	case errors.Is(err, state.ErrFull):
		return nil, refuse(connect.CodeUnavailable, "too many turns wait: %w", state.ErrFull)
	case err != nil:
		return nil, s.failed(ctx, "the turn could not be stored", err)
	}
	return &agentruntimev1.StartResponse{Duplicate: duplicate}, nil
}

// catalog keeps the tool catalog a request brings and takes it out of the
// request. It reports whether the caller has to send it.
func (s *Service) catalog(ctx context.Context, set *agentruntimev1.Toolset) (need bool, err error) {
	hash, text := set.GetCatalogHash(), set.GetCatalogJson()
	if text == "" {
		if hash == "" {
			return false, nil
		}
		known, err := s.Ledger.Catalog(ctx, hash)
		if err != nil {
			return false, s.failed(ctx, "the tool catalog could not be read", err)
		}
		return known == nil, nil
	}
	if sum := sha256.Sum256([]byte(text)); hex.EncodeToString(sum[:]) != hash {
		return false, refuse(connect.CodeInvalidArgument, "the tool catalog does not match its hash")
	}
	if err = isObject(text); err != nil {
		return false, refuse(connect.CodeInvalidArgument, "tool catalog: %w", err)
	}
	if err = s.Ledger.SaveCatalog(ctx, hash, []byte(text)); err != nil {
		return false, s.failed(ctx, "the tool catalog could not be stored", err)
	}
	set.CatalogJson = ""
	return false, nil
}

func isObject(text string) error {
	value, err := js.Parse(text)
	if err == nil && js.AsObject(value) == nil {
		err = errors.New("not an object")
	}
	return err
}

func (s *Service) EstimateContext(ctx context.Context, r *agentruntimev1.EstimateContextRequest) (*agentruntimev1.EstimateContextResponse, error) {
	need, err := s.catalog(ctx, r.GetToolset())
	if err != nil {
		return nil, err
	}
	if need {
		return &agentruntimev1.EstimateContextResponse{NeedCatalog: true}, nil
	}
	estimate, err := s.Engine.Estimate(ctx, &agentruntimev1.StartRequest{
		Scope: r.GetScope(), Context: r.GetContext(), Toolset: r.GetToolset(), Route: r.GetRoute(),
		Compression: &agentruntimev1.Compression{Enabled: true},
	})
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	estimate.PendingActions = r.GetPendingActions()
	return &agentruntimev1.EstimateContextResponse{Estimate: estimate}, nil
}

func (s *Service) AttachTrace(ctx context.Context, r *agentruntimev1.AttachTraceRequest) (*agentruntimev1.AttachTraceResponse, error) {
	if r.GetTurnId() == "" || r.GetEventId() == "" {
		return nil, refuse(connect.CodeInvalidArgument, "turn_id and event_id are required")
	}
	if s.Traces != nil {
		if err := s.Traces.Attach(ctx, r.GetTurnId(), r.GetEventId(), r.GetResultJson()); errors.Is(err, tracing.ErrInvalid) {
			return nil, refuse(connect.CodeInvalidArgument, "%w", err)
		} else if err != nil {
			return nil, s.failed(ctx, "the result could not be added to the trace", err)
		}
	}
	return &agentruntimev1.AttachTraceResponse{}, nil
}

// Purge ends a turn and removes what is left of it. The caller repeats it
// until it succeeds.
func (s *Service) Purge(ctx context.Context, r *agentruntimev1.PurgeRequest) (*agentruntimev1.PurgeResponse, error) {
	turn := r.GetTurnId()
	if turn == "" {
		return nil, refuse(connect.CodeInvalidArgument, "turn_id is required")
	}
	stop := &agentruntimev1.SignalRequest{TurnId: turn, SignalId: "purge", SentAtMs: time.Now().UnixMilli(), Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "source_deleted"}}}
	if _, err := s.send(ctx, stop); err != nil && connect.CodeOf(err) != connect.CodeNotFound {
		return nil, err
	}
	// Its state goes once the host has heard of the end.
	for end := time.Now().Add(s.closing); ; {
		phase, err := s.Ledger.Phase(ctx, turn)
		if err != nil {
			return nil, s.failed(ctx, "the turn could not be read", err)
		}
		if phase == "" {
			break
		}
		if time.Now().After(end) {
			return nil, refuse(connect.CodeUnavailable, "the turn has not ended yet")
		}
		if err = pause(ctx, 100*time.Millisecond); err != nil {
			return nil, err
		}
	}
	if s.Traces != nil {
		if err := s.Traces.Purge(ctx, turn); err != nil {
			return nil, s.failed(ctx, "the trace could not be removed", err)
		}
	}
	return &agentruntimev1.PurgeResponse{}, nil
}

func pause(ctx context.Context, wait time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(wait):
		return nil
	}
}

func errorf(format string, args ...any) error { return fmt.Errorf(format, args...) }
