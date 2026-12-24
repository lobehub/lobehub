// Package hello is the example service. A real service replaces it.
package hello

import (
	"context"
	"errors"
	"log/slog"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	hellov1 "github.com/lobehub/lobehub/go/gen/lobehub/hello/v1"
	"github.com/lobehub/lobehub/go/oidc/store/db"
)

type Service struct {
	DB    db.DBTX
	Slots business.Slots
}

func (s *Service) SayHello(ctx context.Context, req *hellov1.SayHelloRequest) (*hellov1.SayHelloResponse, error) {
	if req.GetName() == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("name is empty"))
	}
	count, err := db.New(s.DB).CountEnabledClients(ctx)
	if err != nil {
		// The cause names tables and hosts, which a caller has no use for.
		slog.ErrorContext(ctx, "count clients", "error", err)
		return nil, connect.NewError(connect.CodeUnavailable, errors.New("the database did not answer"))
	}
	message, err := s.Slots.Greeting(ctx, req.GetName())
	if refusal := (*connect.Error)(nil); errors.As(err, &refusal) && !connect.IsWireError(err) {
		return nil, refusal
	} else if err != nil {
		// Only a refusal that the slot itself made is written for the caller.
		slog.ErrorContext(ctx, "greeting", "error", err)
		return nil, connect.NewError(connect.CodeInternal, errors.New("the greeting failed"))
	}
	return &hellov1.SayHelloResponse{Message: message, Caller: caller.Name(ctx), EnabledClientCount: count}, nil
}
