// Package bridge connects the Go Gateway to explicitly selected gateway
// modules. A pool is scoped to one service identity and route revision. No
// peers or user connections are opened until a live request needs one.
package bridge

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

const (
	path           = "/internal/agent-runtime/v1/ws"
	handshakeLimit = 6 * time.Second
	responseLimit  = 35 * time.Second
	// maxFrame is the largest frame in either direction. A device call or its
	// result may be as large as one message to a Durable Object can be.
	maxFrame       = 1 << 20
	maxDeviceFrame = 32 << 20
	// replySlack is for what surrounds a result that is as large as it can be.
	replySlack    = 64 << 10
	maxPeers      = 4096
	maxConcurrent = 32
)

// RouteVersion is that of the gateway Workers, which have it in their code too. A
// peer with another one is refused.
const RouteVersion = 1

type Config struct {
	Role       string
	URL, Token string
	// RequestSecret is for the proxy in front of the peer, see edge.Headers.
	RequestSecret string
	Version       uint64
	Idle          time.Duration
}

type Pool struct {
	cfg                                        Config
	ctx                                        context.Context
	cancel                                     context.CancelFunc
	mu                                         sync.Mutex
	wg                                         sync.WaitGroup
	peers                                      map[key]*peer
	forwarded                                  atomic.Uint64
	handshakes, reconnects, busy, wireBytes    atomic.Uint64
	dials, sent, received, readBytes, declined atomic.Uint64
	idleCloses, idleNanos                      atomic.Uint64
	failed, broken                             atomic.Uint64
	trouble                                    atomic.Value // why the last connection failed, or empty
	connected, inflight, pendingBytes          atomic.Int64
	frameCapacity, windowCapacity              atomic.Int64
}

type key struct{ target, scope string }

type peer struct {
	writers    sync.Map // original open request id -> context.CancelFunc
	key        key
	refs       int
	idle       *time.Timer
	generation uint64
	idleSince  time.Time
	dial       chan struct{}
	current    *socket
	live       *socket // protected by Pool.mu, clears on peer disconnect
}

type socket struct {
	pool         *Pool
	link         *peer
	ws           *websocket.Conn
	cap          int
	capabilities []string
	window       int
	mu           sync.Mutex
	pending      map[string]chan reply
	writer       chan struct{}
	bytes        int
	done         chan struct{}
}

type Stream struct {
	openID   string
	life     context.Context
	cancel   context.CancelFunc
	pool     *Pool
	peer     *peer
	id       string
	instance string
	epoch    uint64
	mu       sync.Mutex
	seq      uint64
	closed   bool
	// connecting is how long calls waited for a connection.
	connecting atomic.Int64
}

type frame struct {
	Type     string `json:"type"`
	ID       string `json:"id"`
	StreamID string `json:"streamId"`
	Instance string `json:"instance"`
	Epoch    uint64 `json:"epoch"`
	Seq      uint64 `json:"seq"`
	Payload  any    `json:"payload"`
}

type reply struct {
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Seq     uint64          `json:"seq"`
	Code    string          `json:"code"`
	Payload json.RawMessage `json:"payload"`
}

var (
	ErrUnavailable = errors.New("bridge unavailable")
	ErrBusy        = errors.New("bridge backpressure")
	ErrProtocol    = errors.New("invalid bridge response")
	ErrAuth        = errors.New("bridge authorization rejected")
	// ErrTooLarge means that the frame did not leave this process.
	ErrTooLarge = fmt.Errorf("%w: frame too large", ErrBusy)
)

// Rejection is what the peer answered instead of doing something.
type Rejection struct{ Kind, Code string }

func (r *Rejection) Error() string { return "bridge rejected " + r.Kind + ": " + r.Code }

// StepError tells how far a call got.
type StepError struct {
	// Step is "connect", or "answer" once there was a connection.
	Step string
	Err  error
}

func (e *StepError) Error() string { return e.Step + ": " + e.Err.Error() }

func (e *StepError) Unwrap() error { return e.Err }

// unavailable keeps why a connection failed, without the address and what is in its query.
func unavailable(res *http.Response, err error) error {
	if res != nil {
		return fmt.Errorf("%w: HTTP %d", ErrUnavailable, res.StatusCode)
	}
	var request *url.Error
	if errors.As(err, &request) {
		err = request.Err
	}
	return fmt.Errorf("%w: %v", ErrUnavailable, err)
}

func (c Config) frameLimit() int {
	if c.Role == "device" {
		return maxDeviceFrame
	}
	return maxFrame
}

func New(cfg Config) (*Pool, error) {
	u, err := url.Parse(cfg.URL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || len(cfg.Token) < 32 || strings.TrimSpace(cfg.Token) != cfg.Token ||
		cfg.Version == 0 || cfg.Version > 1<<53-1 || (cfg.Role != "agent" && cfg.Role != "device") {
		return nil, errors.New("bridge requires a service token, role, route version and WSS endpoint")
	}
	local := u.Hostname() == "127.0.0.1" || u.Hostname() == "::1" || u.Hostname() == "localhost"
	if u.Scheme != "wss" && (!local || u.Scheme != "ws") {
		return nil, errors.New("non-local bridge requires wss")
	}
	if cfg.Idle == 0 {
		cfg.Idle = 5 * time.Second
	}
	if cfg.Idle < 0 || cfg.Idle > time.Minute {
		return nil, errors.New("bridge idle must be at most one minute")
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Pool{cfg: cfg, ctx: ctx, cancel: cancel, peers: map[key]*peer{}}, nil
}

func (p *Pool) Version() uint64 { return p.cfg.Version }

func (p *Pool) Stats() (uint64, uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return uint64(len(p.peers)), p.forwarded.Load()
}

type Budget struct {
	Streams, Connections, Idle, Pending, Bytes, Handshakes, Reconnects, Rejected, Written uint64
	Dials, Sent, Received, ReadBytes, Declined, Acknowledged, IdleCloses, IdleMillis      uint64
	FrameCapacity, WindowCapacity                                                         uint64
	// Failed connections did not open. Broken ones were lost while in use.
	Failed, Broken uint64
	// Up is whether the last connection opened, or none was tried yet. Bridges
	// connect when they are needed, so no connection is no outage.
	Up bool
}

func (p *Pool) Budget() Budget {
	v := Budget{Connections: uint64(p.connected.Load()), Pending: uint64(p.inflight.Load()), Bytes: uint64(p.pendingBytes.Load()), Handshakes: p.handshakes.Load(), Reconnects: p.reconnects.Load(), Rejected: p.busy.Load(), Written: p.wireBytes.Load()}
	v.Dials, v.Sent, v.Received = p.dials.Load(), p.sent.Load(), p.received.Load()
	v.ReadBytes, v.Acknowledged, v.Declined = p.readBytes.Load(), p.forwarded.Load(), p.declined.Load()
	v.IdleCloses, v.IdleMillis = p.idleCloses.Load(), p.idleNanos.Load()/uint64(time.Millisecond)
	v.Failed, v.Broken, v.Up = p.failed.Load(), p.broken.Load(), p.reason() == ""
	v.FrameCapacity, v.WindowCapacity = uint64(p.frameCapacity.Load()), uint64(p.windowCapacity.Load())
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, link := range p.peers {
		v.Streams += uint64(link.refs)
		if link.refs == 0 && !link.idleSince.IsZero() {
			v.Idle++
		}
	}
	return v
}

func (p *Pool) reason() string {
	reason, _ := p.trouble.Load().(string)
	return reason
}

// dialed counts how a connection went, and tells when that changes.
func (p *Pool) dialed(ctx context.Context, err error) {
	reason := ""
	switch {
	case p.ctx.Err() != nil || err != nil && errors.Is(ctx.Err(), context.Canceled):
		return
	case errors.Is(err, ErrAuth):
		reason = "unauthorized"
	case errors.Is(err, ErrProtocol):
		reason = "incompatible"
	case err != nil:
		reason = "unavailable"
	}
	if err != nil {
		p.failed.Add(1)
	}
	switch before, _ := p.trouble.Swap(reason).(string); {
	case before == reason:
	case reason == "":
		slog.Info("a bridge connects again", "role", p.cfg.Role)
	default:
		slog.Warn("a bridge cannot connect", "role", p.cfg.Role, "reason", reason)
	}
}

func (p *Pool) Close() {
	p.mu.Lock()
	p.cancel()
	old := p.peers
	p.peers = map[key]*peer{}
	for _, peer := range old {
		if peer.idle != nil {
			peer.idle.Stop()
			p.endIdle(peer)
		}
	}
	p.mu.Unlock()
	for _, peer := range old {
		peer.shutdown()
	}
	p.wg.Wait()
}

func (p *Pool) Acquire(target, scope, streamID string, epoch uint64) (*Stream, error) {
	if target == "" || len(target) > 300 || scope == "" || len(scope) > 256 || streamID == "" || len(streamID) > 256 || epoch == 0 || epoch > 1<<53-1 {
		return nil, ErrProtocol
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ctx.Err() != nil {
		return nil, ErrUnavailable
	}
	k := key{target, scope}
	link := p.peers[k]
	if link == nil {
		if len(p.peers) >= maxPeers {
			p.busy.Add(1)
			return nil, ErrBusy
		}
		link = &peer{key: k, dial: make(chan struct{}, 1)}
		p.peers[k] = link
	}
	if link.refs >= maxConcurrent {
		p.busy.Add(1)
		return nil, ErrBusy
	}
	link.generation++
	if link.idle != nil {
		link.idle.Stop()
		p.endIdle(link)
		link.idle = nil
	}
	link.refs++
	life, cancel := context.WithCancel(p.ctx)
	return &Stream{life: life, cancel: cancel, pool: p, peer: link, id: streamID, instance: rand.Text(), epoch: epoch}, nil
}

// Caller holds p.mu. Each idle interval ends exactly once on reuse, shutdown
// or expiry, even when an old timer has already started executing.
func (p *Pool) endIdle(link *peer) {
	if !link.idleSince.IsZero() {
		p.idleNanos.Add(uint64(time.Since(link.idleSince)))
		link.idleSince = time.Time{}
	}
}

// Crowded reports whether calls to the same target use more than half of the
// streams that it may have. A call that only waits should not hold one then:
// the others could not be made anymore.
func (s *Stream) Crowded() bool {
	s.pool.mu.Lock()
	defer s.pool.mu.Unlock()
	return s.peer.refs > maxConcurrent/2
}

// WatchPublisher lets an agent authority reject a previously acknowledged
// open after another gateway takes over. Old peers can ignore the opt-in.
// The cancellation affects only the matching upstream publishing operation.
func (s *Stream) WatchPublisher(stop context.CancelFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.seq != 0 || s.openID != "" || stop == nil || s.pool.cfg.Role != "agent" {
		return
	}
	s.openID = rand.Text()
	s.peer.writers.Store(s.openID, stop)
}

// Close never starts a background dial. Only the last stream arms the idle
// timer. Reuse invalidates an old timer even after its callback has started.
func (s *Stream) Close() {
	s.cancel()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	s.closed = true
	if s.openID != "" {
		s.peer.writers.Delete(s.openID)
	}
	p, link := s.pool, s.peer
	p.mu.Lock()
	defer p.mu.Unlock()
	link.refs--
	if link.refs != 0 || p.ctx.Err() != nil {
		return
	}
	if link.live == nil {
		// A rejected dial or an unused acquisition owns no socket or
		// timer. A burst of either must not exhaust the peer cache.
		delete(p.peers, link.key)
		return
	}
	generation := link.generation
	link.idleSince = time.Now()
	link.idle = time.AfterFunc(p.cfg.Idle, func() {
		p.mu.Lock()
		if p.peers[link.key] != link || link.generation != generation || link.refs != 0 {
			p.mu.Unlock()
			return
		}
		delete(p.peers, link.key)
		p.endIdle(link)
		p.mu.Unlock()
		if link.shutdown() {
			p.idleCloses.Add(1)
		}
	})
}

func (link *peer) shutdown() bool {
	link.dial <- struct{}{}
	defer func() { <-link.dial }()
	if link.current != nil {
		closed := link.current.fail()
		link.current = nil
		return closed
	}
	return false
}

func (link *peer) connect(ctx context.Context, p *Pool) (*socket, error) {
	// A slow first handshake must not extend a sibling stream's deadline.
	select {
	case link.dial <- struct{}{}:
		defer func() { <-link.dial }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if p.ctx.Err() != nil {
		return nil, ErrUnavailable
	}
	if link.current != nil {
		select {
		case <-link.current.done:
			link.current = nil
		default:
			return link.current, nil
		}
	}
	c, err := link.open(ctx, p)
	p.dialed(ctx, err)
	return c, err
}

// open makes a new connection. The caller holds link.dial.
func (link *peer) open(ctx context.Context, p *Pool) (*socket, error) {
	u, _ := url.Parse(p.cfg.URL)
	u.Path = strings.TrimRight(u.Path, "/") + path
	u.RawQuery = url.Values{"target": {link.key.target}, "scope": {link.key.scope}, "routeVersion": {strconv.FormatUint(p.cfg.Version, 10)}, "protocol": {"1"}}.Encode()
	if p.cfg.Role == "agent" {
		u.RawQuery += "&retire=1"
	}
	dial, cancel := context.WithTimeout(ctx, handshakeLimit)
	defer cancel()
	stop := context.AfterFunc(p.ctx, cancel)
	defer stop()
	p.dials.Add(1)
	ws, res, err := websocket.Dial(dial, u.String(), &websocket.DialOptions{
		HTTPHeader: Headers(p.cfg.Token, p.cfg.RequestSecret),
		HTTPClient: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	})
	if err != nil {
		if res != nil {
			if res.StatusCode == 401 || res.StatusCode == 403 {
				return nil, ErrAuth
			}
			if res.StatusCode >= 300 && res.StatusCode < 500 {
				return nil, fmt.Errorf("%w: HTTP %d", ErrProtocol, res.StatusCode)
			}
		}
		return nil, unavailable(res, err)
	}
	limit := p.cfg.frameLimit()
	ws.SetReadLimit(int64(limit + replySlack))
	var hello struct {
		Capabilities               []string
		Type, Role                 string
		Protocol, RouteVersion     uint64
		MaxFrameBytes, WindowBytes int
	}
	if wsjson.Read(dial, ws, &hello) != nil || hello.Type != "hello" || hello.Role != p.cfg.Role || hello.Protocol != 1 || hello.RouteVersion != p.cfg.Version ||
		hello.MaxFrameBytes < 1024 || hello.WindowBytes < hello.MaxFrameBytes {
		ws.CloseNow()
		return nil, ErrProtocol
	}
	c := &socket{pool: p, ws: ws, cap: min(hello.MaxFrameBytes, limit), window: min(max(4*maxFrame, 2*limit), hello.WindowBytes), pending: map[string]chan reply{}, writer: make(chan struct{}, 1), done: make(chan struct{})}
	c.capabilities = hello.Capabilities
	c.link = link
	p.mu.Lock()
	if p.ctx.Err() != nil {
		p.mu.Unlock()
		ws.CloseNow()
		return nil, ErrUnavailable
	}
	link.live = c
	p.connected.Add(1)
	p.frameCapacity.Add(int64(c.cap))
	p.windowCapacity.Add(int64(c.window))
	p.handshakes.Add(1)
	p.wg.Go(func() { c.read(p.ctx) })
	link.current = c
	p.mu.Unlock()
	return c, nil
}

func (c *socket) fail() bool {
	c.mu.Lock()
	select {
	case <-c.done:
		c.mu.Unlock()
		return false
	default:
		close(c.done)
		c.pool.connected.Add(-1)
		c.pool.frameCapacity.Add(-int64(c.cap))
		c.pool.windowCapacity.Add(-int64(c.window))
	}
	c.mu.Unlock()
	p, link := c.pool, c.link
	p.mu.Lock()
	if link.live == c {
		link.live = nil
		if link.refs > 0 && p.ctx.Err() == nil {
			p.broken.Add(1)
		}
		if link.refs == 0 && p.peers[link.key] == link {
			delete(p.peers, link.key)
			link.idle.Stop()
			p.endIdle(link)
		}
	}
	p.mu.Unlock()
	_ = c.ws.CloseNow()
	return true
}

func (c *socket) read(ctx context.Context) {
	defer c.fail()
	for {
		var ack reply
		kind, raw, err := c.ws.Read(ctx)
		if err != nil || kind != websocket.MessageText || json.Unmarshal(raw, &ack) != nil {
			return
		}
		c.pool.received.Add(1)
		c.pool.readBytes.Add(uint64(len(raw)))
		if ack.Type == "reject" && ack.Code == "stale_publisher" && ack.Seq == 1 {
			if stop, ok := c.link.writers.LoadAndDelete(ack.ID); ok {
				stop.(context.CancelFunc)()
			}
		}
		c.mu.Lock()
		if ch := c.pending[ack.ID]; ch != nil {
			select {
			case ch <- ack:
			default:
			}
		}
		c.mu.Unlock()
	}
}

func (c *socket) send(ctx context.Context, raw []byte) error {
	// Wait for the shared writer using the stream's own deadline. Once a
	// frame starts writing, cancellation must not tear down other streams.
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-c.done:
		return ErrUnavailable
	case c.writer <- struct{}{}:
		defer func() { <-c.writer }()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// A large frame gets a second more for each MiB.
	write, cancel := context.WithTimeout(c.pool.ctx, handshakeLimit+time.Duration(len(raw)>>20)*time.Second)
	defer cancel()
	if err := c.ws.Write(write, websocket.MessageText, raw); err != nil {
		c.fail()
		return ErrUnavailable
	}
	c.pool.wireBytes.Add(uint64(len(raw)))
	c.pool.sent.Add(1)
	return nil
}

func (c *socket) exchange(ctx context.Context, id string, raw []byte) (reply, error) {
	ch := make(chan reply, 1)
	if len(raw) > c.cap {
		c.pool.busy.Add(1)
		return reply{}, ErrTooLarge
	}
	c.mu.Lock()
	if c.bytes+len(raw) > c.window || len(c.pending) >= maxConcurrent {
		c.mu.Unlock()
		c.pool.busy.Add(1)
		return reply{}, ErrBusy
	}
	c.pool.inflight.Add(1)
	c.pool.pendingBytes.Add(int64(len(raw)))
	defer c.pool.inflight.Add(-1)
	defer c.pool.pendingBytes.Add(-int64(len(raw)))
	c.bytes += len(raw)
	c.pending[id] = ch
	c.mu.Unlock()
	defer func() { c.mu.Lock(); delete(c.pending, id); c.bytes -= len(raw); c.mu.Unlock() }()
	if err := c.send(ctx, raw); err != nil {
		return reply{}, err
	}
	timer := time.NewTimer(responseLimit)
	defer timer.Stop()
	select {
	case a := <-ch:
		return a, nil
	case <-ctx.Done():
		return reply{}, ctx.Err()
	case <-timer.C:
		return reply{}, context.DeadlineExceeded
	case <-c.done:
		return reply{}, ErrUnavailable
	}
}

// Connecting is how long the calls of this stream waited for a connection, added up. The rest of
// their time the peer took to answer.
func (s *Stream) Connecting() time.Duration { return time.Duration(s.connecting.Load()) }

// Call retries replayable event frames on transport loss. Once a device
// dispatch may have left this instance, reconnect to probe that dispatch only.
// Logical rejection, authorization failure and an uncertain timeout never
// switch to another route. Each stream has its own contiguous sequence.
func (s *Stream) Call(ctx context.Context, kind string, payload, out any) error {
	// One unacknowledged frame per stream. Do not retain concurrent callers
	// or their payloads behind a slow acknowledgement.
	if !s.mu.TryLock() {
		s.pool.busy.Add(1)
		return ErrBusy
	}
	defer s.mu.Unlock()
	if s.closed || s.life.Err() != nil {
		return ErrUnavailable
	}
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(s.life, cancel)
	defer stop()
	defer cancel()
	request := frame{kind, rand.Text(), s.id, s.instance, s.epoch, s.seq + 1, payload}
	if kind == "open" && request.Seq == 1 && s.openID != "" {
		request.ID = s.openID
	}
	raw, err := Encode(request)
	if err != nil {
		return err
	}
	var failure error = ErrUnavailable
	for attempt := range 2 {
		if attempt > 0 {
			s.pool.reconnects.Add(1)
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		began := time.Now()
		socket, err := s.peer.connect(ctx, s.pool)
		s.connecting.Add(int64(time.Since(began)))
		if err != nil {
			failure = &StepError{"connect", err}
			if errors.Is(err, ErrUnavailable) {
				continue
			}
			return failure
		}
		// A v1 peer without a capability list predates negotiation. An
		// explicit list is binding, including the probe needed after an
		// ambiguous dispatch. Never send a write without that recovery path.
		if caps := socket.capabilities; caps != nil && (!slices.Contains(caps, request.Type) || request.Type == "dispatch" && !slices.Contains(caps, "probe")) {
			s.pool.declined.Add(1)
			return ErrProtocol
		}
		ack, err := socket.exchange(ctx, request.ID, raw)
		if err != nil {
			failure = &StepError{"answer", err}
		}
		if errors.Is(err, ErrUnavailable) {
			if s.pool.cfg.Role == "device" && request.Type == "dispatch" {
				request.Type = "probe"
				request.ID = rand.Text()
				// The original action is immutable. A recovery probe must
				// never resend executable data or expose a private prompt.
				binding, ok := payload.(interface{ ProbePayload() any })
				if !ok {
					return ErrProtocol
				}
				request.Payload = binding.ProbePayload()
				raw, err = Encode(request)
				if err != nil {
					return err
				}
			}
			continue
		}
		if err != nil {
			return failure
		}
		if ack.Type == "reject" {
			s.pool.declined.Add(1)
			return &StepError{"answer", &Rejection{kind, ack.Code}}
		}
		if ack.Type != "ack" || ack.Seq != request.Seq {
			return ErrProtocol
		}
		// Early v1 agent peers acknowledged opens without returning any
		// cursor snapshot. Absence is valid only for this optional payload.
		if out != nil && !(request.Type == "open" && len(ack.Payload) == 0) && json.Unmarshal(ack.Payload, out) != nil {
			return ErrProtocol
		}
		s.seq = ack.Seq
		s.pool.forwarded.Add(1)
		return nil
	}
	return failure
}

// Encode leaves HTML as it is. Escaping makes a source file up to six times as
// long, and it might not fit into a frame then.
func Encode(value any) ([]byte, error) {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	err := encoder.Encode(value)
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), err
}
