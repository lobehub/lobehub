// Package store writes the business records of a turn to PostgreSQL. The
// tables belong to LobeHub: this package neither migrates them nor adds
// columns. Every write locks the operation first and is refused once another
// worker claimed the turn or the turn ended. Every write can be repeated.
package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

var (
	// ErrFenced means another worker owns the turn, or it already ended.
	ErrFenced = errors.New("turn is owned by another worker or has ended")
	// ErrGone means a record the write needs was deleted.
	ErrGone = errors.New("conversation record no longer exists")
)

type Store struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// Turn identifies the operation that owns a write. The optional fields are nil
// when the operation has no such parent.
type Turn struct {
	ID          string
	UserID      string
	WorkspaceID *string
	AgentID     *string
	TopicID     string
	ThreadID    *string
	GroupID     *string
	ParentID    *string
	StartedAt   time.Time
	Epoch       int64
}

// EndedError reports a turn that already reached its end. CommitID tells the
// caller whether it was its own commit, and HistoryRev is what Finish returned.
type EndedError struct {
	Status, CommitID string
	HistoryRev       int64
}

func (e *EndedError) Error() string { return "turn already ended as " + e.Status }

func parked(status string) bool {
	return status == "waiting_for_human" || status == "waiting_for_async_tool" || status == "waiting_for_client"
}

func unfinished(status string) bool { return status == "running" || parked(status) }

// Claim records the epoch on the operation and sets it running. It is the only
// write that accepts a larger epoch than the stored one. With ErrGone it still
// returns an operation that lost its conversation, so that it can be finished.
func (s *Store) Claim(ctx context.Context, id string, epoch int64) (Turn, error) {
	q := db.New(s.pool)
	row, err := q.ClaimOperation(ctx, db.ClaimOperationParams{ID: id, Epoch: epoch})
	if errors.Is(err, pgx.ErrNoRows) {
		held, err := q.ReadOperation(ctx, id)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return Turn{}, ErrGone
		case err != nil:
			return Turn{}, err
		case !unfinished(held.Status):
			return Turn{}, &EndedError{Status: held.Status, CommitID: held.CommitID, HistoryRev: held.CommittedRev}
		}
		return Turn{}, ErrFenced
	}
	if err != nil {
		return Turn{}, err
	}
	t := Turn{
		ID: row.ID, UserID: row.UserID, WorkspaceID: row.WorkspaceID, AgentID: row.AgentID, ThreadID: row.ThreadID, GroupID: row.ChatGroupID,
		ParentID: row.ParentOperationID, StartedAt: row.CreatedAt, Epoch: epoch,
	}
	if row.StartedAt != nil {
		t.StartedAt = *row.StartedAt
	}
	if row.TopicID == nil {
		return t, ErrGone
	}
	t.TopicID = *row.TopicID
	return t, nil
}

// Heartbeat keeps the operation visibly alive during a long step.
func (s *Store) Heartbeat(ctx context.Context, t Turn) error {
	n, err := db.New(s.pool).TouchOperation(ctx, db.TouchOperationParams{ID: t.ID, Epoch: t.Epoch})
	if err == nil && n == 0 {
		return ErrFenced
	}
	return err
}

type scope int

const (
	rowsOnly scope = iota
	// withTopic also changes the topic, which must be locked before the operation.
	withTopic
)

// write runs one fenced transaction. Locks are always taken in the order
// topic, thread, operation, rows, the same as LobeHub does.
func (s *Store) write(ctx context.Context, t Turn, sc scope, fn func(*db.Queries) error) error {
	// A deadlock or serialization failure rolled everything back.
	for attempt := 0; ; attempt++ {
		err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
			q := db.New(tx)
			if sc == withTopic {
				_, err := q.LockTopic(ctx, db.LockTopicParams{ID: t.TopicID, UserID: t.UserID, WorkspaceID: t.WorkspaceID})
				if err == nil && t.ThreadID != nil {
					_, err = q.LockThread(ctx, db.LockThreadParams{ID: *t.ThreadID, TopicID: t.TopicID})
				}
				if err != nil {
					return missing(err)
				}
			}
			held, err := q.LockOperation(ctx, t.ID)
			if err != nil {
				return missing(err)
			}
			if held.Epoch != t.Epoch {
				return ErrFenced
			}
			if !unfinished(held.Status) {
				return &EndedError{Status: held.Status, CommitID: held.CommitID, HistoryRev: held.CommittedRev}
			}
			return fn(q)
		})
		var pg *pgconn.PgError
		if attempt < 3 && errors.As(err, &pg) && (pg.Code == "40P01" || pg.Code == "40001") {
			continue
		}
		// The topic or a parent row was deleted while the turn ran.
		if errors.As(err, &pg) && pg.Code == "23503" {
			return fmt.Errorf("%w: %s", ErrGone, pg.ConstraintName)
		}
		return err
	}
}

func missing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrGone
	}
	return err
}

// Temporary reports whether a failed write can succeed when it is repeated:
// the database did not answer, or gave up for reasons of its own.
func Temporary(err error) bool {
	if err == nil || errors.Is(err, ErrFenced) || errors.Is(err, ErrGone) {
		return false
	}
	var pg *pgconn.PgError
	if !errors.As(err, &pg) {
		var ended *EndedError
		return !errors.As(err, &ended)
	}
	switch pg.Code[:2] {
	case "08", "40", "53", "55", "57", "58", "XX":
		return true
	}
	return false
}
