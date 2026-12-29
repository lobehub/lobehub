package store

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// ProviderVault reads the encrypted key vault of a provider someone connected.
func (s *Store) ProviderVault(ctx context.Context, row string) (string, error) {
	vault, err := db.New(s.pool).ReadProviderVault(ctx, row)
	return vault, missing(err)
}

// ChangeProviderVault replaces the key vault with what change makes of it. No
// one else can change the row meanwhile. An empty result leaves it as it is.
func (s *Store) ChangeProviderVault(ctx context.Context, row string, change func(vault string) (string, error)) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		vault, err := q.LockProviderVault(ctx, row)
		if err != nil {
			return missing(err)
		}
		next, err := change(vault)
		if err != nil || next == "" {
			return err
		}
		return q.SaveProviderVault(ctx, db.SaveProviderVaultParams{RowID: row, Vault: &next})
	})
}
