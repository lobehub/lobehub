// Package passkey lists the passkeys of a user. Better Auth, in the main server,
// adds and removes them and signs users in with them.
//
// It has no counterpart in tRPC.
package passkey

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/store/db"
)

// Service implements PasskeyService.
type Service struct {
	queries *db.Queries
}

func New(pool *pgxpool.Pool) *Service {
	return &Service{queries: db.New(pool)}
}

func (s *Service) ListPasskeys(ctx context.Context, _ *apiv1.ListPasskeysRequest) (*apiv1.ListPasskeysResponse, error) {
	rows, err := s.queries.ListPasskeys(ctx, identity.Of(ctx).UserID)
	if err != nil {
		return nil, err
	}
	out := &apiv1.ListPasskeysResponse{}
	for _, it := range rows {
		out.Passkeys = append(out.Passkeys, &apiv1.Passkey{Id: it.ID, Name: it.Name, RpId: it.RpID})
	}
	return out, nil
}
