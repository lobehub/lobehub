// Package ledger keeps the execution state of unfinished turns in Redis: who
// owns a turn, how far it got, which signals wait for it and which events the
// host has not confirmed yet. Every change is one atomic script guarded by the
// lease of its owner. Business rows are the store package's concern.
package ledger

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/fleet"
	"github.com/lobehub/lobehub/go/agent/keys"
)

const (
	// Lease is how long a silent worker keeps a turn.
	Lease = 20 * time.Second
	// MaxCrashes workers lost in a row without a completed step end a turn, as
	// in the previous engine. From Strained on a process holds one such turn.
	// claim.lua uses the same number.
	MaxCrashes = 3
	Strained   = 2
	// SteerLimit counts the messages waiting here and in the public queue.
	SteerLimit = 20
)

var (
	// ErrLost means that another worker may own the turn now. The caller stops
	// at once and changes nothing more.
	ErrLost = errors.New("turn is no longer owned")
	// ErrAhead means that a signal arrived which the decision has not seen.
	ErrAhead = errors.New("a newer signal arrived")
	// ErrWithdrawn means that a steer of the change was withdrawn meanwhile.
	// Nothing was saved.
	ErrWithdrawn = errors.New("a message was withdrawn")
	ErrFull      = errors.New("too many unfinished turns")
	// ErrOwner means that the turn ID belongs to somebody else's turn.
	ErrOwner = errors.New("turn belongs to another conversation")
)

//go:embed lua/*.lua
var sources embed.FS

func script(name string) *redis.Script {
	prelude, err := sources.ReadFile("lua/prelude.lua")
	body, err2 := sources.ReadFile("lua/" + name + ".lua")
	if err = errors.Join(err, err2); err != nil {
		panic(err)
	}
	return redis.NewScript(string(prelude) + string(body))
}

var (
	startScript  = script("start")
	signalScript = script("signal")
	claimScript  = script("claim")
	renewScript  = script("renew")
	saveScript   = script("save")
	settleScript = script("settle")
	dropScript   = script("drop")
	eventScript  = script("event")
)

type Config struct {
	Deployment string
	Worker     string
	// Release is equal for all workers of one rollout. Empty turns off the rule
	// that a turn leaves the release that is being replaced.
	Release string
	// Limit is the number of unfinished turns in one partition.
	Limit int
}

type Ledger struct {
	db  *redis.Client
	cfg Config
}

func New(db *redis.Client, cfg Config) *Ledger {
	if cfg.Limit == 0 {
		cfg.Limit = 4096
	}
	return &Ledger{db: db, cfg: cfg}
}

// Deployment names whose turns these are.
func (l *Ledger) Deployment() string { return l.cfg.Deployment }

// Report tells the scheduler that this worker lives. Leave takes it off the
// list.
func (l *Ledger) Report(ctx context.Context, state fleet.State, free int) error {
	return fleet.Report(ctx, l.db, l.cfg.Deployment, fleet.Worker{ID: l.cfg.Worker, Release: l.cfg.Release, State: state, Free: free})
}

func (l *Ledger) Leave(ctx context.Context) error {
	return fleet.Leave(ctx, l.db, l.cfg.Deployment, l.cfg.Worker)
}

func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func random() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (l *Ledger) index(partition int, name string) string {
	return durable.Prefix(l.cfg.Deployment, partition) + "run:" + name
}

func (l *Ledger) key(turn, name string) string {
	return l.index(durable.Partition(turn), digest(turn)+":"+name)
}

func (l *Ledger) keys(turn string) []string {
	p := durable.Partition(turn)
	return append([]string{
		l.key(turn, "head"), l.key(turn, "parts"), l.key(turn, "inbox"), l.key(turn, "steers"), l.key(turn, "events"),
		l.index(p, "due"), l.index(p, "turns"), l.index(p, "outbox"), fleet.Key(l.cfg.Deployment, turn),
	}, TraceKeys(l.cfg.Deployment, turn)...)
}

func (l *Ledger) channel() string { return keys.Signal + digest(l.cfg.Deployment) }

// run returns the status and the rest of a script's reply.
func (l *Ledger) run(ctx context.Context, s *redis.Script, turn string, args ...any) (string, []any, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	reply, err := s.Run(ctx, l.db, l.keys(turn), append([]any{turn}, args...)...).Slice()
	if err != nil {
		return "", nil, fmt.Errorf("execution state: %w", err)
	}
	if len(reply) == 0 {
		return "", nil, errors.New("execution state: empty reply")
	}
	status, _ := reply[0].(string)
	return status, reply[1:], nil
}

func unexpected(status string) error { return fmt.Errorf("execution state: unexpected %q", status) }

// Start stores a new turn and queues it. owner names the conversation, group
// shares the workers fairly. catalog is the hash of the catalog that the request
// refers to, if any. A repeated start keeps the first request.
func (l *Ledger) Start(ctx context.Context, turn, owner, group, catalog string, request []byte) (duplicate bool, err error) {
	status, _, err := l.run(ctx, startScript, turn, digest(owner), group, request, l.cfg.Limit, l.channel(), catalog)
	if err != nil {
		return false, err
	}
	switch status {
	case "ok", "duplicate":
		return status == "duplicate", nil
	case "conflict":
		return false, ErrOwner
	case "full":
		return false, ErrFull
	}
	return false, unexpected(status)
}

// Drop removes a turn, for example one whose operation ended long ago.
func (l *Ledger) Drop(ctx context.Context, turn string) error {
	_, _, err := l.run(ctx, dropScript, turn)
	return err
}

// catalogTTL is how long a catalog stays that no unfinished turn refers to. The
// watchdog renews the others, and may be away for less than this.
const catalogTTL = 7 * 24 * time.Hour

func (l *Ledger) catalogKey(hash string) string {
	return keys.Catalog + digest(l.cfg.Deployment) + ":" + hash
}

// Catalog returns nil when the catalog is not stored. Reading keeps it alive.
func (l *Ledger) Catalog(ctx context.Context, hash string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	raw, err := l.db.GetEx(ctx, l.catalogKey(hash), catalogTTL).Bytes()
	if errors.Is(err, redis.Nil) {
		return nil, nil
	}
	return raw, err
}

func (l *Ledger) SaveCatalog(ctx context.Context, hash string, catalog []byte) error {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	return l.db.Set(ctx, l.catalogKey(hash), catalog, catalogTTL).Err()
}

// KeepCatalogs renews catalogs without reading them, and returns those that are
// gone.
func (l *Ledger) KeepCatalogs(ctx context.Context, hashes []string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	kept := make([]*redis.BoolCmd, len(hashes))
	if _, err := l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, hash := range hashes {
			kept[i] = p.PExpire(ctx, l.catalogKey(hash), catalogTTL)
		}
		return nil
	}); err != nil {
		return nil, err
	}
	var gone []string
	for i, hash := range hashes {
		if !kept[i].Val() {
			gone = append(gone, hash)
		}
	}
	return gone, nil
}

func number(v any) int64 {
	switch v := v.(type) {
	case int64:
		return v
	case string:
		n, _ := strconv.ParseInt(v, 10, 64)
		return n
	}
	return 0
}

func text(v any) string {
	s, _ := v.(string)
	return s
}
