package agentgateway

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

//go:embed tail.lua
var tailSource string

var tailScript = redis.NewScript(tailSource)

const (
	refreshInterval = 3 * time.Second
	cacheDeadline   = 2 * time.Second
	replicas        = 8 // independent local readers; each operation belongs to one lane
)

// Instance IDs resolve exclusively through this administrator-supplied map.
// A Redis record can never supply an upstream URL or credential.
type ClusterConfig struct {
	RedisURL     string
	DeploymentID string
	InstanceID   string
	Peers        map[string]string
	PeerToken    string
}

type cluster struct {
	queued                  sync.Map
	db                      *redis.Client
	deployment, channel     string
	workers                 [replicas]chan notice
	reads, repairs, dropped atomic.Uint64
	publishers              atomic.Int64
}

type notice struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Retired string `json:"retired,omitempty"`
}

func fingerprint(v string) string {
	d := sha256.Sum256([]byte(v))
	return hex.EncodeToString(d[:])
}

func newCluster(cfg ClusterConfig) (*cluster, error) {
	if !validID(cfg.DeploymentID) {
		return nil, errors.New("gateway cluster requires a deployment ID")
	}
	u, err := url.Parse(cfg.RedisURL)
	if err != nil || u.Hostname() == "" || u.RawQuery != "" || u.Fragment != "" ||
		u.Scheme != "rediss" && (u.Scheme != "redis" || u.Hostname() != "localhost" && !net.ParseIP(u.Hostname()).IsLoopback()) {
		return nil, errors.New("gateway Redis requires rediss or loopback")
	}
	opt, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		return nil, errors.New("invalid gateway Redis endpoint")
	}
	opt.MaxRetries = -1
	opt.PoolSize = 32
	opt.MaxActiveConns = 32
	opt.MaxIdleConns = 8
	opt.ConnMaxIdleTime = time.Minute
	opt.ContextTimeoutEnabled = true
	opt.DialTimeout = cacheDeadline
	opt.ReadTimeout = cacheDeadline
	opt.WriteTimeout = cacheDeadline
	opt.PoolTimeout = cacheDeadline
	c := &cluster{db: redis.NewClient(opt), deployment: cfg.DeploymentID, channel: redisdb.Changes(cfg.DeploymentID)}
	for i := range c.workers {
		c.workers[i] = make(chan notice, 512)
	}
	ctx, stop := context.WithTimeout(context.Background(), cacheDeadline)
	defer stop()
	if c.db.Ping(ctx).Err() != nil {
		c.db.Close()
		return nil, errors.New("gateway Redis unavailable")
	}
	return c, nil
}

// keys are what the gateways know about a turn. Each scope has events of its own.
func (c *cluster) keys(id, scope string) []string {
	of := func(ids ...string) string { return redisdb.In(redisdb.Gateway, c.deployment, []string{id}, ids...) }
	return []string{of("state"), of("seen"), of("events", scope)}
}

// operations lists the latest turns.
func (c *cluster) operations() string { return redisdb.Of(redisdb.Gateway, c.deployment, "operations") }

func (c *cluster) tail(parent context.Context, id, scope, cmd string, args ...any) *redis.Cmd {
	names := c.keys(id, scope)
	lease := (publisherIdle + retention) / time.Second
	if cmd == "release" {
		lease = retention / time.Second
	}
	argv := append([]any{cmd, int64(lease)}, args...)
	ctx, stop := context.WithTimeout(parent, cacheDeadline)
	defer stop()
	return tailScript.Run(ctx, c.db, names, argv...)
}

// notify tells the other gateways that a turn changed. It is only a hint: what
// changed is stored by then, and whoever missed it reads that a little later.
func (c *cluster) notify(parent context.Context, n notice) bool {
	// The change is made, whoever asked for it may be gone.
	ctx, stop := context.WithTimeout(context.WithoutCancel(parent), cacheDeadline)
	defer stop()
	if err := c.db.Publish(ctx, c.channel, encode(n)).Err(); err != nil {
		c.dropped.Add(1)
		slog.Warn("cannot tell the other gateways of a change", observe.OperationID, n.ID, "kind", n.Kind, "error", err)
		return false
	}
	return true
}

func (c *cluster) open(ctx context.Context, init Init, publisher string, cursors *viewCursors) string {
	if !init.valid() {
		return "invalid_init"
	}
	identity := init
	identity.StreamID, identity.Epoch = "", 0
	status, err := c.tail(ctx, init.OperationID, "", "open", fingerprint(string(encode(identity))), init.Epoch, init.StreamID, publisher, encode(init), rand.Text(), fingerprint(init.UserID), init.Scope).StringSlice()
	if err != nil || len(status) == 0 {
		return "gateway_unavailable"
	}
	if status[0] != "" {
		return status[0]
	}
	if len(status) != 5 {
		return "gateway_unavailable"
	}
	owner, errOwner := strconv.ParseUint(status[1], 10, 53)
	public, errPublic := strconv.ParseUint(status[2], 10, 53)
	if errOwner != nil || errPublic != nil || init.Scope == "visitor" && owner != 0 {
		return "gateway_unavailable"
	}
	cursors.OwnerViewSeq, cursors.PublicViewSeq = owner, public
	// Until this is recorded, the next one to open the turn says so again. A window
	// that hears it twice learns nothing new.
	if status[3] != "" && c.notify(ctx, notice{ID: init.OperationID, Kind: "running"}) {
		_ = c.tail(context.WithoutCancel(ctx), init.OperationID, "", "announced").Err()
	}
	// The displaced gateway can close its idle upstream without waiting for
	// another frame. No live publisher nonce or client credential is exposed.
	if status[4] != "" {
		c.notify(ctx, notice{ID: init.OperationID, Kind: "retired", Retired: status[4]})
	}
	c.publishers.Add(1)
	// DC discovery is best effort and never determines event ownership.
	c.index(ctx, init.OperationID)
	return ""
}

func (c *cluster) index(parent context.Context, id string) {
	ctx, stop := context.WithTimeout(parent, cacheDeadline)
	defer stop()
	key := c.operations()
	_, _ = c.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		p.ZAdd(ctx, key, redis.Z{Member: id, Score: float64(time.Now().UnixMilli())})
		p.ZRemRangeByRank(ctx, key, 0, -maxOperations-1)
		p.Expire(ctx, key, publisherIdle+retention)
		return nil
	})
}

func (c *cluster) publish(ctx context.Context, init Init, f frame, publisher string) string {
	view, terminal, code := prepare(init, &f)
	if code != "" {
		return code
	}
	scope := "owner"
	if init.Scope == "visitor" {
		scope = "visitor"
	}
	if view.Scope != "" && view.Scope != init.Scope {
		scope = view.Scope
	}
	if scope == "owner" && init.Scope != "" && init.Scope != "owner" {
		return "invalid_scope"
	}
	digest := fingerprint(string(f.Event))
	status, err := c.tail(ctx, init.OperationID, scope, "publish", publisher, f.EventID, digest, scope, []byte(f.Event), terminal, view.ViewSeq, maxReplayEvents, maxReplayBytes, maxKeys).Text()
	if err != nil {
		return "gateway_unavailable"
	}
	if status == "" {
		c.notify(ctx, notice{ID: init.OperationID, Kind: terminal})
	}
	return status
}

func (c *cluster) release(ctx context.Context, id, publisher string) {
	c.publishers.Add(-1)
	_ = c.tail(ctx, id, "", "release", publisher).Err()
}

// The read script returns one scope and one contiguous suffix. User cutoff
// checks are taken in the same Redis turn so a revoked reader cannot receive a
// later event while its detach notification is still in flight.
type snapshot struct {
	Init
	status, incarnation string
	publishing          bool
	revoked             map[string]int64
	seq                 uint64
	frames              [][]byte
}

func numbered(id string, seq uint64, kind string, event json.RawMessage) []byte {
	return encode(struct {
		Type        string          `json:"type"`
		OperationID string          `json:"operationId"`
		ID          string          `json:"id"`
		Event       json.RawMessage `json:"event,omitempty"`
	}{kind, id, strconv.FormatUint(seq, 10), event})
}

func (c *cluster) read(ctx context.Context, id, scope string, after uint64, users []string) (*snapshot, error) {
	args := make([]any, 2, len(users)+2)
	args[0], args[1] = scope, after
	for _, u := range users {
		args = append(args, fingerprint(u))
	}
	values, err := c.tail(ctx, id, scope, "read", args...).StringSlice()
	c.reads.Add(1)
	if err != nil || len(values) == 0 {
		return nil, err
	}
	invalid := errors.New("invalid gateway snapshot")
	if len(values) < 7+len(users) {
		return nil, invalid
	}
	snap := &snapshot{status: values[1], incarnation: values[2], publishing: values[3] != "", revoked: make(map[string]int64)}
	if json.Unmarshal([]byte(values[0]), &snap.Init) != nil || snap.OperationID != id || !snap.Init.valid() {
		return nil, invalid
	}
	snap.seq, err = strconv.ParseUint(values[4], 10, 53)
	if err != nil {
		return nil, invalid
	}
	for i, u := range append([]string{snap.UserID}, users...) {
		if v := values[i+6]; v != "" {
			cutoff, err := strconv.ParseInt(v, 10, 64)
			if err != nil {
				return nil, invalid
			}
			snap.revoked[u] = cutoff
		}
	}
	items := values[len(users)+7:]
	if uint64(len(items)) > snap.seq {
		return nil, invalid
	}
	for i, item := range items {
		data := json.RawMessage(item)
		if !json.Valid(data) {
			return nil, invalid
		}
		seq := snap.seq - uint64(len(items)-i) + 1
		snap.frames = append(snap.frames, numbered(id, seq, "agent_event", data))
	}
	if snap.status != "running" {
		terminal := json.RawMessage(values[5])
		if scope != "owner" {
			terminal = encode(map[string]any{"type": "agent_runtime_end", "operationId": id, "data": map[string]string{"status": snap.status}})
		}
		if !json.Valid(terminal) {
			return nil, invalid
		}
		snap.frames = append(snap.frames, numbered(id, snap.seq+1, "agent_event", terminal), numbered(id, snap.seq+2, "session_complete", nil))
		snap.seq += 2
	}
	return snap, nil
}

func (p *snapshot) authorized(b *browser) bool {
	if cutoff, ok := p.revoked[b.userID]; ok && (b.auth.IssuedAt == nil || b.auth.IssuedAt.Unix() <= cutoff) {
		return false
	}
	if p.Scope == "visitor" {
		return b.auth.Scope == "visitor" && b.auth.OperationID == p.OperationID && b.userID == p.UserID
	}
	if b.auth.Scope == "" {
		return b.userID == p.UserID
	}
	return b.auth.OperationID == p.OperationID && b.auth.Scope != "visitor" && b.auth.Scope != "owner" && b.auth.Scope != p.Scope
}

func (p *snapshot) since(cursor uint64) ([][]byte, bool) {
	floor := p.seq - uint64(len(p.frames))
	start := min(max(cursor, floor), p.seq) - floor
	return p.frames[start:], cursor < floor || cursor > p.seq
}

func (s *Server) startReaders() {
	c := s.cluster
	if c == nil || s.agentPeer != nil {
		return
	}
	// One shared subscription per gateway. No runtime resources follow the
	// lifetime of a browser, operation or pending approval.
	events := c.db.Subscribe(s.ctx, c.channel)
	start, stop := context.WithTimeout(s.ctx, cacheDeadline)
	_, _ = events.Receive(start)
	stop()
	s.connections.Go(func() {
		defer events.Close()
		tick := time.NewTicker(refreshInterval)
		defer tick.Stop()
		ch := events.Channel(redis.WithChannelSize(1024))
		for {
			select {
			case <-s.ctx.Done():
				return
			case m, ok := <-ch:
				if !ok {
					ch = nil
					continue
				}
				var n notice
				if len(m.Payload) > 2048 || json.Unmarshal([]byte(m.Payload), &n) != nil || !validID(n.ID) {
					continue
				}
				if n.Kind == "retired" {
					s.retireWriter(n.ID, n.Retired)
					continue
				}
				s.mu.Lock()
				interested := len(s.subscribers[n.ID]) > 0 || n.Kind != "" && len(s.users) > 0
				s.mu.Unlock()
				if interested {
					c.signal(n)
				}
			case <-tick.C:
				s.mu.Lock()
				for id := range s.subscribers {
					c.signal(notice{ID: id, Kind: "repair"})
				}
				s.mu.Unlock()
			}
		}
	})
	for _, queue := range c.workers {
		s.connections.Go(func() {
			for {
				select {
				case <-s.ctx.Done():
					return
				case n := <-queue:
					if n.Kind == "" || n.Kind == "repair" {
						c.queued.Delete(n.ID)
					}
					s.syncTail(n)
				}
			}
		})
	}
}

func (c *cluster) signal(n notice) {
	coalesce := n.Kind == "" || n.Kind == "repair"
	if coalesce {
		if _, loaded := c.queued.LoadOrStore(n.ID, true); loaded {
			return
		}
	}
	d := sha256.Sum256([]byte(n.ID))
	select {
	case c.workers[int(d[0])%len(c.workers)] <- n:
	default:
		if coalesce {
			c.queued.Delete(n.ID)
		}
		c.dropped.Add(1)
	}
}

type watchers struct {
	seen    map[string]struct{}
	clients map[*browser]subscription
	users   []string
	min     uint64
}

func (s *Server) syncTail(n notice) {
	s.mu.Lock()
	groups := map[string]*watchers{}
	for b := range s.subscribers[n.ID] {
		scope := b.auth.Scope
		if scope == "" {
			scope = "owner"
		}
		group := groups[scope]
		sub := b.subs[n.ID]
		if group == nil {
			group = &watchers{clients: make(map[*browser]subscription), seen: make(map[string]struct{}), min: sub.cursor}
			groups[scope] = group
		}
		group.clients[b] = sub
		if _, ok := group.seen[b.userID]; !ok {
			group.seen[b.userID] = struct{}{}
			group.users = append(group.users, b.userID)
		}
		group.min = min(group.min, sub.cursor)
	}
	lifecycle := n.Kind != "" && n.Kind != "repair" && n.Kind != "revoked" && len(s.users) > 0
	if lifecycle && groups["owner"] == nil {
		groups["owner"] = &watchers{min: 1<<53 - 1}
	}
	s.mu.Unlock()
	for scope, group := range groups {
		snap, err := s.cluster.read(s.ctx, n.ID, scope, group.min, group.users)
		if err != nil {
			continue
		}
		s.mu.Lock()
		announce := lifecycle && scope == "owner" && snap != nil && snap.Scope != "visitor" && n.Kind == snap.status
		if announce && n.Kind == "running" {
			s.lifecycle(&operation{Init: snap.Init, revokedAt: snap.revoked}, n.Kind)
		}
		for b, sub := range group.clients {
			if latest, ok := b.subs[n.ID]; !ok || latest != sub {
				continue
			}
			if snap == nil {
				if !sub.pending {
					b.enqueue(encode(map[string]any{"type": "resume_complete", "operationId": n.ID, "pending": true, "gap": sub.synced || sub.cursor > 0}))
					sub.pending = true
					b.subs[n.ID] = sub
				}
				continue
			}
			if !snap.authorized(b) {
				s.reject(b, n.ID, "forbidden")
				if _, revoked := snap.revoked[b.userID]; revoked {
					b.finishRejection()
				}
				continue
			}
			frames, gap := snap.since(sub.cursor)
			if sub.synced && sub.incarnation != snap.incarnation {
				gap = true
			}
			if n.Kind == "repair" && len(frames) > 0 {
				s.cluster.repairs.Add(1)
			}
			if !sub.synced || sub.pending || gap || snap.status != "running" {
				out := make([][]byte, len(frames), len(frames)+1)
				copy(out, frames)
				out = append(out, encode(map[string]any{"type": "resume_complete", "operationId": n.ID, "gap": gap, "status": snap.status}))
				b.enqueue(out...)
			} else if len(frames) > 0 {
				b.enqueue(frames...)
			}
			sub.cursor, sub.synced, sub.pending, sub.incarnation = snap.seq, true, false, snap.incarnation
			if snap.status != "running" {
				s.unsub(b, n.ID)
			} else {
				b.subs[n.ID] = sub
			}
		}
		// The mux may unsubscribe when it receives a terminal lifecycle.
		// Queue the owner's final event and session_complete first.
		if announce && n.Kind != "running" {
			s.lifecycle(&operation{Init: snap.Init, revokedAt: snap.revoked}, n.Kind)
		}
		s.mu.Unlock()
	}
}
