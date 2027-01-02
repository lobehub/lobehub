// Package state keeps the execution state of unfinished turns in Redis: who
// owns a turn, how far it got, which signals wait for it and which events the
// host has not confirmed yet. Every change is one atomic script guarded by the
// lease of its owner. Business rows are the store package's concern.
package state

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agenda"
	"github.com/lobehub/lobehub/go/internal/agentruntime/fleet"
	"github.com/lobehub/lobehub/go/internal/redisdb"

	"github.com/lobehub/lobehub/go/internal/observe"
)

const (
	// Lease is how long a silent worker keeps a turn.
	Lease = 20 * time.Second
	// MaxCrashes workers lost in a row without a completed step end a turn. From
	// Strained on a process holds one such turn.
	MaxCrashes = 6
	Strained   = 2
	// SteerLimit counts the messages waiting here and in the public queue.
	SteerLimit = 20
	// SteerRoom is how large the messages waiting here may be together. A worker
	// reads all of them at once, so what they take when compressed does not count.
	SteerRoom = 32 << 20
)

// waits is how long a turn waits before each new try. What killed its worker may
// go away by itself, and the previous engine tried for about as long. The try after
// the last wait ends the turn. If even that fails, it is tried again after the last
// wait each time.
var waits = [MaxCrashes - 1]time.Duration{0, 30 * time.Second, 2 * time.Minute, 5 * time.Minute, 15 * time.Minute}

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
	return agenda.Script(string(prelude), string(body))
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
	forgetScript = script("forget")
	unreadScript = script("unread")
	brokeScript  = script("broke")
	excuseScript = script("excuse")
	clearScript  = script("clear")
)

type Config struct {
	Deployment string
	Worker     string
	// Release is equal for all workers of one rollout. Empty turns off the rule
	// that a turn leaves the release that is being replaced.
	Release string
	// Limit is about how many unfinished turns there can be.
	Limit int
	// Waits is how long a turn waits after each worker it lost, nil for the usual
	// times.
	Waits []time.Duration
	// Objects takes what is too large for Redis. nil leaves it there.
	Objects Objects
	Log     *slog.Logger
}

type Ledger struct {
	db   *redis.Client
	cfg  Config
	book agenda.Book

	// others are the workers as of the last report of this one.
	mu       sync.Mutex
	others   []fleet.Worker
	listed   time.Time
	untraced atomic.Bool

	// clearing removes the objects of finished turns.
	clearing sync.WaitGroup
	clearers chan struct{}
}

func New(db *redis.Client, cfg Config) *Ledger {
	if cfg.Limit == 0 {
		cfg.Limit = 65536
	}
	if cfg.Waits == nil {
		cfg.Waits = waits[:]
	}
	if cfg.Log == nil {
		cfg.Log = slog.Default()
	}
	return &Ledger{db: db, cfg: cfg, book: Lists(db, cfg.Deployment), clearers: make(chan struct{}, 8)}
}

// Deployment names whose turns these are.
func (l *Ledger) Deployment() string { return l.cfg.Deployment }

// pauses are the waits as the scripts read them.
func (l *Ledger) pauses() string {
	var out strings.Builder
	for _, wait := range l.cfg.Waits {
		fmt.Fprintf(&out, "%d ", wait.Milliseconds())
	}
	return out.String()
}

// Report tells the others that this worker lives, and learns the same about
// them. Leave takes it off the list.
func (l *Ledger) Report(ctx context.Context, state fleet.State, accepts bool) error {
	asked := time.Now()
	all, err := fleet.Report(ctx, l.db, l.cfg.Deployment, fleet.Worker{ID: l.cfg.Worker, Release: l.cfg.Release, State: state, Accepts: accepts})
	if err != nil {
		return err
	}
	l.mu.Lock()
	l.others, l.listed = all, asked
	l.mu.Unlock()
	full, err := l.db.Exists(ctx, PausedKey(l.cfg.Deployment)).Result()
	if err == nil {
		l.untraced.Store(full == 1)
	}
	return err
}

// releases says whether another worker accepts turns on another release, and
// which releases the workers are leaving. Without a recent report it knows of
// none, and a turn goes to whoever asks.
func (l *Ledger) releases() (elsewhere bool, leaving []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if time.Since(l.listed) > fleet.Fresh {
		return false, nil
	}
	for _, w := range l.others {
		switch {
		case w.ID == l.cfg.Worker || !w.Alive:
		case w.State == fleet.Draining:
			leaving = append(leaving, w.Release)
		default:
			elsewhere = elsewhere || w.Release != l.cfg.Release
		}
	}
	return elsewhere, leaving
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

// Lists are the lists of a deployment. "due" has the turns that a worker can
// claim, "outbox" those with an event for the host. The others are about traces,
// see TraceKeys.
func Lists(db *redis.Client, deployment string) agenda.Book {
	return agenda.Book{DB: db, Key: func(list string) string {
		switch list {
		case "due", "outbox":
			return redisdb.Of(redisdb.Exec, deployment, list)
		}
		return redisdb.Of(redisdb.Trace, deployment, list)
	}}
}

func (l *Ledger) key(turn, name string) string {
	return redisdb.In(redisdb.Exec, l.cfg.Deployment, []string{turn}, name)
}

func (l *Ledger) keys(turn string) []string {
	return append([]string{l.key(turn, "head"), l.key(turn, "parts"), l.key(turn, "inbox"), l.key(turn, "steers"), l.key(turn, "events")},
		TraceKeys(l.cfg.Deployment, turn)...)
}

func (l *Ledger) channel() string { return redisdb.Signals(l.cfg.Deployment) }

// run returns the status and the rest of a script's reply. Those come also with
// agenda.ErrBehind: the change was made, and a list did not follow.
func (l *Ledger) run(ctx context.Context, s *redis.Script, turn string, args ...any) (string, []any, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	raw, behind := l.book.Run(ctx, s, l.keys(turn), turn, args...)
	if behind != nil && !errors.Is(behind, agenda.ErrBehind) {
		return "", nil, fmt.Errorf("execution state: %w", behind)
	}
	reply, _ := raw.([]any)
	if len(reply) == 0 {
		return "", nil, errors.New("execution state: empty reply")
	}
	return text(reply[0]), reply[1:], behind
}

// try is run for a change that nobody repeats. The watchdog repairs the lists.
func (l *Ledger) try(ctx context.Context, s *redis.Script, turn string, args ...any) (string, []any, error) {
	status, rest, err := l.run(ctx, s, turn, args...)
	if errors.Is(err, agenda.ErrBehind) {
		err = nil
	}
	return status, rest, err
}

// call tells the workers to look at a turn. It comes after the lists: one that
// looks there finds the turn. A worker that misses it looks again by itself.
func (l *Ledger) call(ctx context.Context, turn string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), redisdb.Timeout)
	defer cancel()
	if err := l.db.Publish(ctx, l.channel(), turn).Err(); err != nil {
		l.cfg.Log.Warn("the workers were not told to look at a turn", observe.OperationID, turn, "error", err)
	}
}

func unexpected(status string) error { return fmt.Errorf("execution state: unexpected %q", status) }

// registerScript puts a turn on the list of all turns, whose only other changes
// compare the entry: it is new every time.
var registerScript = redis.NewScript(`
local old = redis.call("HGET", KEYS[1], ARGV[1])
local group = ARGV[3]
if old then
  group = string.match(old, "^%d+:%x+:(.*)$") or group
elseif tonumber(ARGV[4]) > 0 and redis.call("HLEN", KEYS[1]) >= tonumber(ARGV[4]) then
  return 0
end
local t = redis.call("TIME")
redis.call("HSET", KEYS[1], ARGV[1], (t[1] * 1000 + math.floor(t[2] / 1000)) .. ":" .. ARGV[2] .. ":" .. group)
return 1`)

var unlistScript = redis.NewScript(`
if redis.call("HGET", KEYS[1], ARGV[1]) == ARGV[2] then return redis.call("HDEL", KEYS[1], ARGV[1]) end
return 0`)

// turns lists every turn whose state is not removed yet, with the time it was
// put there and its group. A turn is there before it has a state, and as long as
// it has one. So nothing is left behind that nobody finds.
func (l *Ledger) turns() string { return redisdb.Of(redisdb.Exec, l.cfg.Deployment, "turns") }

func (l *Ledger) register(ctx context.Context, turn, group string, limit int) error {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	done, err := registerScript.Run(ctx, l.db, []string{l.turns()}, turn, random(), group, limit).Int()
	if err == nil && done == 0 {
		return ErrFull
	}
	return err
}

func (l *Ledger) entry(ctx context.Context, turn string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	entry, err := l.db.HGet(ctx, l.turns(), turn).Result()
	if errors.Is(err, redis.Nil) {
		return "", nil
	}
	return entry, err
}

// unlist takes a turn off that list, unless somebody put it there again.
func (l *Ledger) unlist(ctx context.Context, turn, entry string) error {
	if entry == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	return unlistScript.Run(ctx, l.db, []string{l.turns()}, turn, entry).Err()
}

func listed(entry string) (at time.Time, group string) {
	stamp, rest, _ := strings.Cut(entry, ":")
	_, group, _ = strings.Cut(rest, ":")
	ms, _ := strconv.ParseInt(stamp, 10, 64)
	return time.UnixMilli(ms), group
}

// Request is a turn to start.
type Request struct {
	Turn string
	// Owner names the conversation, Group shares the workers fairly.
	Owner, Group string
	// Catalog is the hash of the catalog that the request refers to, if any.
	Catalog string
	// Start is what the end of a turn needs, whatever happens. It is small and
	// always in Redis. Content is everything else.
	Start, Content []byte
}

// The parts that a turn begins with.
const (
	StartPart   = "start"
	ContentPart = "content"
)

// Start stores a new turn and queues it. A repeated start keeps the first
// request.
func (l *Ledger) Start(ctx context.Context, r Request) (duplicate bool, err error) {
	owner := digest(r.Owner)
	if len(r.Content) >= large {
		// Nothing has to be stored for a turn that is there.
		if status, _, err := l.run(ctx, startScript, r.Turn, owner); err != nil || status != "missing" {
			return started(status, err)
		}
	}
	if err = l.register(ctx, r.Turn, r.Group, l.cfg.Limit); err != nil {
		return false, err
	}
	content, objects, err := l.pack(ctx, ctx, r.Turn, r.Content, strict)
	if err != nil {
		return false, err
	}
	status, _, err := l.run(ctx, startScript, r.Turn, owner, r.Group, r.Catalog, len(r.Start)+len(r.Content), objects,
		StartPart, r.Start, ContentPart, content)
	if status == "ok" {
		l.call(ctx, r.Turn)
	}
	return started(status, err)
}

func started(status string, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	switch status {
	case "ok", "duplicate":
		return status == "duplicate", nil
	case "conflict":
		return false, ErrOwner
	}
	return false, unexpected(status)
}

// Drop removes a turn, for example one whose operation ended long ago.
func (l *Ledger) Drop(ctx context.Context, turn string) error {
	entry, err := l.entry(ctx, turn)
	if err != nil {
		return err
	}
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	objects, err := l.db.HExists(read, l.key(turn, "head"), "objects").Result()
	cancel()
	if err != nil {
		return err
	}
	if objects {
		if err := l.deleteObjects(ctx, turn); err != nil {
			l.cfg.Log.Warn("the content of a turn stays until it expires", observe.OperationID, turn, "error", err)
		}
	}
	if _, _, err = l.try(ctx, dropScript, turn); err != nil {
		return err
	}
	return l.unlist(ctx, turn, entry)
}

func (l *Ledger) deleteObjects(ctx context.Context, turn string) error {
	if l.cfg.Objects == nil {
		return errors.New("no object store is configured")
	}
	ctx, cancel := context.WithTimeout(ctx, deleteTime)
	defer cancel()
	return l.cfg.Objects.Delete(ctx, l.place(turn))
}

// over removes what is left of a turn whose end the host has confirmed: the
// objects, then the state, then the turn from the list of all.
func (l *Ledger) over(ctx context.Context, turn string, objects bool) {
	if !objects {
		l.clear(ctx, turn, nil)
		return
	}
	// The outbox shows the turn again later if nobody has time now.
	select {
	case l.clearers <- struct{}{}:
		l.clearing.Go(func() {
			defer func() { <-l.clearers }()
			ctx := context.WithoutCancel(ctx)
			l.clear(ctx, turn, l.deleteObjects(ctx, turn))
		})
	default:
	}
}

// Cleared waits until no turn is being removed here.
func (l *Ledger) Cleared() { l.clearing.Wait() }

// clearAgain is the pause before the objects of a turn are deleted again. After
// a few times the bucket has to do it, whose objects expire.
const clearAgain = time.Minute

func (l *Ledger) clear(ctx context.Context, turn string, failed error) {
	entry, err := l.entry(ctx, turn)
	if err == nil {
		wait := time.Duration(0)
		if failed != nil {
			wait = clearAgain
		}
		var status string
		if status, _, err = l.try(ctx, clearScript, turn, wait.Milliseconds()); err == nil && status == "ok" {
			err = l.unlist(ctx, turn, entry)
		}
	}
	if err = errors.Join(failed, err); err != nil {
		l.cfg.Log.Warn("a turn that ended is not removed yet", observe.OperationID, turn, "error", err)
	}
}

// catalogTTL is how long a catalog stays that no unfinished turn refers to. The
// watchdog renews the others, and may be away for less than this.
const catalogTTL = 7 * 24 * time.Hour

func (l *Ledger) catalogKey(hash string) string {
	return redisdb.Of(redisdb.Catalog, l.cfg.Deployment, hash)
}

// Catalog returns nil when the catalog is not stored. Reading keeps it alive.
func (l *Ledger) Catalog(ctx context.Context, hash string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	raw, err := l.db.GetEx(ctx, l.catalogKey(hash), catalogTTL).Bytes()
	if errors.Is(err, redis.Nil) {
		return nil, nil
	}
	return raw, err
}

func (l *Ledger) SaveCatalog(ctx context.Context, hash string, catalog []byte) error {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	return l.db.Set(ctx, l.catalogKey(hash), catalog, catalogTTL).Err()
}

// KeepCatalogs renews catalogs without reading them, and returns those that are
// gone.
func (l *Ledger) KeepCatalogs(ctx context.Context, hashes []string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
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
