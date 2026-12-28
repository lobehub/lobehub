package gateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"strconv"
	"sync/atomic"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/agent/bridge"
)

type subscription struct {
	cursor, serial  uint64
	synced, pending bool
	incarnation     string
}

type browser struct {
	serial      uint64
	userID      string
	auth        userClaims
	subs        map[string]subscription
	queue       chan [][]byte
	queuedBytes atomic.Int64
	cancel      context.CancelFunc
	slow        *atomic.Uint64
	dropped     atomic.Bool
}

type request struct {
	Type        string `json:"type"`
	OperationID string `json:"operationId"`
	LastEventID string `json:"lastEventId"`
}

// encode leaves HTML as it is, or a page could not take a large event of it.
func encode(v any) []byte {
	data, err := bridge.Encode(v)
	if err != nil {
		// Only typed server frames and previously validated JSON reach this point.
		panic(err)
	}
	return data
}

// A stalled page may reconnect and replay. It never stalls the publishing
// Worker or other subscribers. Queue the whole replay as one ordered batch.
func (b *browser) enqueue(frames ...[]byte) {
	if b.dropped.Load() {
		return
	}
	var size int64
	for _, frame := range frames {
		size += int64(len(frame))
	}
	// Charge only accepted frames. Concurrent heartbeat replies and replay
	// must share the same byte budget, even while the socket is closing.
	for pending := b.queuedBytes.Load(); pending+size <= maxPendingBytes; pending = b.queuedBytes.Load() {
		if !b.queuedBytes.CompareAndSwap(pending, pending+size) {
			continue
		}
		select {
		case b.queue <- frames:
			return
		default:
			b.queuedBytes.Add(-size)
		}
		break
	}
	if b.dropped.CompareAndSwap(false, true) {
		if b.slow != nil {
			b.slow.Add(1)
		}
		b.cancel()
	}
}

// Scoped muxes must receive subscribe_failed before close. Otherwise the
// transport reconnects forever with a subscription that has lost access.
func (b *browser) finishRejection() {
	if b.auth.OperationID != "" {
		b.enqueue()
	}
}

func (b *browser) writeLoop(ctx context.Context, ws *websocket.Conn) {
	defer b.cancel()
	for {
		select {
		case <-ctx.Done():
			return
		case frames := <-b.queue:
			if frames == nil {
				return
			}
			for _, data := range frames {
				writeCtx, cancel := context.WithTimeout(ctx, writeTimeout)
				err := ws.Write(writeCtx, websocket.MessageText, data)
				cancel()
				if err != nil {
					return
				}
				b.queuedBytes.Add(-int64(len(data)))
			}
		}
	}
}

// Far more pages than one person keeps open, and 1/64 of a default gateway.
const maxUserWindows = 512

// windowOwner is who a limit on windows applies to. A ticket for one run
// counts apart from its owner's pages, since visitors may hold one too.
type windowOwner struct{ userID, operationID string }

// holdWindow counts a window against its user, whose ticket opens any number
// of them. It reports false when the user has enough.
func (s *Server) holdWindow(auth userClaims) (release func(), ok bool) {
	owner := windowOwner{auth.Subject, auth.OperationID}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.windows[owner] >= s.cfg.MaxUserWindows {
		s.gate.overload.Add(1)
		return nil, false
	}
	s.windows[owner]++
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.windows[owner]--; s.windows[owner] == 0 {
			delete(s.windows, owner)
		}
	}, true
}

func (s *Server) runBrowser(ctx context.Context, ws *websocket.Conn, auth userClaims) {
	release, ok := s.holdWindow(auth)
	if !ok {
		_ = ws.Close(websocket.StatusTryAgainLater, "too_many_windows")
		return
	}
	defer release()
	userID := auth.Subject
	if auth.OperationID != "" {
		var stop context.CancelFunc
		ctx, stop = context.WithDeadline(ctx, auth.ExpiresAt.Time)
		defer stop()
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	ws.SetReadLimit(16 << 10)
	b := &browser{
		userID: userID, auth: auth, subs: make(map[string]subscription),
		queue: make(chan [][]byte, 128), cancel: cancel, slow: &s.gate.slowWindows,
	}
	b.enqueue(encode(map[string]any{
		"type": "ready", "connectionId": rand.Text(), "protocol": 2, "userId": userID,
	}))
	s.mu.Lock()
	// An operation-scoped observer receives neither the user's lifecycle
	// feed nor a position in their hosted connection count.
	if auth.OperationID == "" {
		if s.users[userID] == nil {
			s.users[userID] = make(map[*browser]struct{})
		}
		s.users[userID][b] = struct{}{}
	}
	s.mu.Unlock()
	done := make(chan struct{})
	go func() { defer close(done); b.writeLoop(ctx, ws) }()
	defer func() {
		cancel()
		s.mu.Lock()
		for id := range b.subs {
			s.unsub(b, id)
		}
		delete(s.users[userID], b)
		if len(s.users[userID]) == 0 {
			delete(s.users, userID)
		}
		s.mu.Unlock()
		<-done
	}()
	for {
		readCtx, stop := context.WithTimeout(ctx, browserIdle)
		kind, data, err := ws.Read(readCtx)
		stop()
		if err != nil {
			return
		}
		var req request
		if kind != websocket.MessageText || json.Unmarshal(data, &req) != nil {
			b.enqueue(encode(map[string]string{"type": "error", "code": "invalid_message", "message": "Expected JSON message"}))
			continue
		}
		switch req.Type {
		case "heartbeat":
			b.enqueue([]byte(`{"type":"heartbeat_ack"}`))
		case "subscribe":
			s.subscribe(b, req)
		case "unsubscribe":
			s.mu.Lock()
			s.unsub(b, req.OperationID)
			s.mu.Unlock()
		default:
			b.enqueue(encode(map[string]string{
				"type": "error", "code": "unsupported", "message": "Unsupported operation",
				"operationId": req.OperationID,
			}))
		}
	}
}

func (s *Server) subscribe(b *browser, r request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := r.OperationID
	if b.auth.OperationID != "" && id != b.auth.OperationID {
		s.reject(b, id, "forbidden")
		return
	}
	var sub subscription
	var err error
	if r.LastEventID != "" {
		sub.cursor, err = strconv.ParseUint(r.LastEventID, 10, 53)
	}
	_, exists := b.subs[id]
	if !validID(id) || err != nil || (!exists && len(b.subs) >= maxSubscriptions) {
		s.reject(b, id, "invalid")
		return
	}
	b.serial++
	sub.serial = b.serial
	b.subs[id] = sub
	if s.subscribers[id] == nil {
		s.subscribers[id] = make(map[*browser]struct{})
	}
	s.subscribers[id][b] = struct{}{}
	if s.cluster != nil {
		s.cluster.signal(notice{ID: id})
		return
	}
	if op := s.ops[id]; op != nil {
		s.replayTo(b, op, sub)
		return
	}
	b.enqueue(encode(map[string]any{
		"type": "resume_complete", "operationId": id, "gap": false, "pending": true,
	}))
}

func (s *Server) reject(b *browser, id, reason string) {
	s.unsub(b, id)
	b.enqueue(encode(map[string]string{
		"type": "subscribe_failed", "operationId": id, "reason": reason,
	}))
}

func (s *Server) unsub(b *browser, id string) {
	delete(b.subs, id)
	delete(s.subscribers[id], b)
	if len(s.subscribers[id]) == 0 {
		delete(s.subscribers, id)
	}
}

// The lock also orders live publishes. A resumed client always sees the
// replay, then resume_complete, then events allocated after this snapshot.
func (s *Server) replayTo(b *browser, op *operation, sub subscription) {
	if op.Scope == "visitor" {
		if b.auth.Scope != "visitor" || b.auth.OperationID != op.OperationID || b.userID != op.UserID || op.revoked(b) {
			s.reject(b, op.OperationID, "forbidden")
			return
		}
	} else if b.auth.Scope == "visitor" {
		s.reject(b, op.OperationID, "forbidden")
		return
	} else if b.auth.Scope != "" {
		scoped := op.projection(b.auth.Scope)
		if b.auth.OperationID != op.OperationID || op.revoked(b) || scoped == nil || scoped == op {
			s.reject(b, op.OperationID, "forbidden")
			return
		}
		op = scoped
	} else if op.UserID != b.userID || op.revoked(b) {
		s.reject(b, op.OperationID, "forbidden")
		return
	}
	frames, gap := op.since(sub.cursor)
	frames = append(frames, encode(map[string]any{
		"type": "resume_complete", "operationId": op.OperationID, "gap": gap,
		"status": op.status,
	}))
	b.enqueue(frames...)
	if op.status != "running" {
		s.unsub(b, op.OperationID)
	}
}

// History is a contiguous suffix. A cursor from another gateway generation
// can be ahead of this sequence, in which case the host repairs the view.
func (op *operation) since(cursor uint64) ([][]byte, bool) {
	before := op.seq - uint64(len(op.history))
	start := min(max(before, cursor), op.seq) - before
	frames := make([][]byte, 0, len(op.history)-int(start)+1)
	for _, item := range op.history[start:] {
		frames = append(frames, item.Value.(entry).data)
	}
	return frames, cursor < before || cursor > op.seq
}
