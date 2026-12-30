package devicegateway

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agenda"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

// Only dispatch evidence and the projected response are retained. Do not
// persist device credentials, tool arguments, target URLs or raw prompts.
type record struct {
	Revision uint64
	Request
	Digest string
	// Connection is the link that got the call. Only it can still be running it.
	Connection    string `json:"connection,omitempty"`
	SessionDigest string `json:"sessionDigest,omitempty"`
	Outcome       Result
	Receipt       string
	Detached      bool `json:"detached,omitempty"`
	Direct        bool `json:"direct,omitempty"`
}

var (
	errConflict = errors.New("conflict")
	errMissing  = errors.New("unregistered")
)

// late says that LobeHub gets the result on its own, and has not taken it yet.
func (r record) late() bool {
	return r.Receipt == "" && r.Outcome.Status == "completed" && (r.Detached || !r.Direct)
}

func digest(raw []byte) string {
	d := sha256.Sum256(raw)
	return hex.EncodeToString(d[:])
}

func indexKey(t Target, id string) []byte {
	return []byte(t.UserID + "\x00" + t.WorkspaceID + "\x00" + t.DeviceID + "\x00" + id)
}

// deviceKeys are the keys of one device. They share a hash slot.
type deviceKeys struct {
	deployment string
	Target
}

func (h *Hub) keys(t Target) deviceKeys { return deviceKeys{h.cfg.DeploymentID, t} }

func (k deviceKeys) of(ids ...string) string {
	return redisdb.In(redisdb.Device, k.deployment, []string{k.UserID, k.WorkspaceID, k.DeviceID}, ids...)
}

// state has the version of the route and the epoch of the last session.
func (k deviceKeys) state() string { return k.of("state") }

// session holds the epoch of the latest session of a link while it is alive.
func (k deviceKeys) session(l link) string       { return k.of("session", l.ID) }
func (k deviceKeys) sending(l link) string       { return k.of("session", l.ID, "sending") }
func (k deviceKeys) dispatch(id string) string   { return k.of("dispatch", id) }
func (k deviceKeys) call(op, tool string) string { return k.of("call", op, tool) }

// pending lists the calls that the device may still run.
func (k deviceKeys) pending() string { return k.of("pending") }

// late is a result on its way to LobeHub. The list of these names it by its key.
func (k deviceKeys) late(id string) string { return k.of("late", id) }

const redisNow = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
`

// known is how long a device is remembered after its last connection or call. The
// epoch must not start again while a record of an older session exists: those
// stay for 24 hours after a deadline that is at most 24 hours away.
const known = 72 * time.Hour

// remember needs the key of the device.
var remember = "redis.call('PEXPIRE', KEYS[1], " + strconv.FormatInt(known.Milliseconds(), 10) + ")\n"

// Session identity survives both an empty replay cache and a change of peers.
// Fence takeover only while a physical write is in progress, with an upper
// bound so a crashed socket never prevents a reconnect.
var sessionScript = redis.NewScript(redisNow + `
local prev = tonumber(redis.call('HGET', KEYS[1], 'route') or '0')
local version = tonumber(ARGV[1])
if version < prev or version > 9007199254740991 then return 0 end
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
if redis.call('ZCARD', KEYS[2]) > 0 then return 0 end
local epoch = redis.call('HINCRBY', KEYS[1], 'epoch', 1)
redis.call('HSET', KEYS[1], 'route', ARGV[1])
` + remember + `
redis.call('SET', KEYS[3], epoch, 'PX', ARGV[2])
return epoch
`)

func (h *Hub) sessionEpoch(t Target, l link) (uint64, error) {
	k := h.keys(t)
	epoch, err := sessionScript.Run(h.ctx, h.db, []string{k.state(), k.sending(l), k.session(l)}, h.cfg.RouteVersion, sessionTTL.Milliseconds()).Uint64()
	if err != nil || epoch == 0 || epoch > 1<<53-1 {
		return 0, errConflict
	}
	return epoch, nil
}

// sessionTTL outlives the lease that a silent connection loses first.
const sessionTTL = 2 * lease

// currentEpoch needs the key of the device and the one of the session.
const currentEpoch = `
if redis.call('HGET', KEYS[1], 'route') ~= ARGV[1] or
   redis.call('GET', KEYS[2]) ~= ARGV[2] then return 0 end
`

var checkSession = redis.NewScript(currentEpoch + `
if ARGV[3] ~= '0' then
  redis.call('PEXPIRE', KEYS[2], ARGV[3])
  ` + remember + `
end
return 1
`)

var deliveryFence = redis.NewScript(redisNow + currentEpoch + `
redis.call('ZADD', KEYS[3], now + ARGV[4], ARGV[3])
redis.call('PEXPIRE', KEYS[3], ARGV[4])
return 1
`)

func (h *Hub) fence(ctx context.Context, s *session) (func(), bool) {
	if s == nil || s.ctx.Err() != nil || !h.current(s, false) {
		return nil, false
	}
	k := h.keys(s.Target)
	sending := k.sending(s.link)
	token := rand.Text()
	matched, err := deliveryFence.Run(ctx, h.db, []string{k.state(), k.session(s.link), sending}, s.RouteVersion, s.SessionEpoch, token, (handshakeTimeout + 2*redisdb.Timeout).Milliseconds()).Int()
	if err != nil || matched != 1 {
		return nil, false
	}
	return func() { _ = h.db.ZRem(h.ctx, sending, token).Err() }, true
}

func (h *Hub) sessionCurrent(s *session, renew bool) bool {
	var ttl int64
	if renew {
		ttl = sessionTTL.Milliseconds()
	}
	k := h.keys(s.Target)
	ok, err := checkSession.Run(s.ctx, h.db, []string{k.state(), k.session(s.link)}, s.RouteVersion, s.SessionEpoch, ttl).Int()
	return err == nil && ok == 1
}

// Reservation, both identities and the reconnect index share one hash slot.
// The payload is never sent when Redis lost the reply to this script.
var reserveDispatch = redis.NewScript(redisNow + currentEpoch + `
local deadline = tonumber(ARGV[3])
if deadline <= now or deadline > now + 86400000 then return {0} end
local prior = redis.call('GET', KEYS[3])
if prior then return {2, prior} end
if redis.call('EXISTS', KEYS[4]) == 1 then return {0} end
` + remember + `
local expires = deadline + 86400000
redis.call('ZADD', KEYS[5], expires, KEYS[3])
if redis.call('PTTL', KEYS[5]) < expires - now then redis.call('PEXPIREAT', KEYS[5], expires) end
redis.call('SET', KEYS[4], KEYS[3], 'PXAT', expires)
redis.call('SET', KEYS[3], ARGV[4], 'PXAT', expires)
return {1}
`)

func (h *Hub) reserve(s *session, req Request) (record, bool, error) {
	if !req.valid() {
		return record{}, false, errConflict
	}
	raw, err := json.Marshal(req)
	if err != nil {
		return record{}, false, err
	}
	rec := record{Request: req, Digest: digest(raw), Connection: s.link.ID, Outcome: Result{Status: "unknown"}}
	if req.Identifier == DelegatedNamespace {
		session := DelegatedSession(req.Arguments)
		if req.ToolName != DelegatedTool || req.ToolCallID != DelegatedCallID(req.OperationID) || session == "" {
			return record{}, false, errConflict
		}
		rec.SessionDigest = digest([]byte(session))
	}
	rec.Arguments, rec.CandidateIDs = nil, nil
	if rec.DispatchContext != nil {
		// Retain only caller/workspace routing identifiers for late receipts; strip
		// executable path boundaries from durable journal entries.
		rec.DispatchContext = &DispatchContext{
			CallerUserID: rec.DispatchContext.CallerUserID,
			WorkspaceID:  rec.DispatchContext.WorkspaceID,
		}
	}
	raw, err = json.Marshal(rec)
	if err != nil {
		return record{}, false, err
	}
	k := h.keys(req.Target)
	values, err := reserveDispatch.Run(h.ctx, h.db, []string{k.state(), k.session(s.link), k.dispatch(req.DispatchID), k.call(req.OperationID, req.ToolCallID), k.pending()}, max(1, req.RouteVersion), req.SessionEpoch, req.DeadlineMS, raw).Slice()
	if err != nil {
		return record{}, false, err
	}
	if len(values) == 1 && values[0] == int64(1) {
		return rec, true, nil
	}
	if len(values) == 2 && values[0] == int64(2) {
		var prev record
		if prior, ok := values[1].(string); ok && json.Unmarshal([]byte(prior), &prev) == nil && prev.Digest == rec.Digest && prev.Target == req.Target && prev.DispatchID == req.DispatchID {
			return prev, false, nil
		}
	}
	return record{}, false, errConflict
}

func (h *Hub) find(t Target, id, op, tool string) (record, error) {
	k := h.keys(t)
	key := k.dispatch(id)
	if id == "" {
		var err error
		key, err = h.db.Get(h.ctx, k.call(op, tool)).Result()
		if errors.Is(err, redis.Nil) {
			return record{}, errMissing
		}
		if err != nil {
			return record{}, err
		}
	}
	raw, err := h.db.Get(h.ctx, key).Bytes()
	if errors.Is(err, redis.Nil) {
		return record{}, errMissing
	}
	if err != nil {
		return record{}, err
	}
	var rec record
	if json.Unmarshal(raw, &rec) != nil || rec.Target != t || k.dispatch(rec.DispatchID) != key || op != "" && rec.OperationID != op || tool != "" && rec.ToolCallID != tool {
		return record{}, errMissing
	}
	return rec, nil
}

// Compare immutable bytes. A replay retries against the latest version, never
// overwriting an earlier completion with progress or silently changing scope.
// A detached response is copied to a record of its own before acknowledging it,
// which has a day of its own. Dispatch TTL must not delete an unacknowledged job.
var saveRecord = agenda.Script("", `
local prior = redis.call('GET', KEYS[1])
if not prior then return -1 end
if prior ~= ARGV[1] then return 0 end
if ARGV[3] == '1' then redis.call('ZREM', KEYS[2], KEYS[1]) end
if ARGV[4] == 'queue' then
  redis.call('HSET', KEYS[3], 'result', ARGV[2])
  redis.call('PEXPIRE', KEYS[3], ARGV[6])
  first(KEYS[3], 'due', now + tonumber(ARGV[5]))
elseif ARGV[4] == 'ack' then
  dismiss(KEYS[3], 'due')
  redis.call('DEL', KEYS[3])
end
redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
return 1
`)

func (h *Hub) update(t Target, id string, change func(*record) error) error {
	k := h.keys(t)
	key := k.dispatch(id)
	for range 8 {
		before, err := h.db.Get(h.ctx, key).Bytes()
		if errors.Is(err, redis.Nil) {
			return errMissing
		}
		if err != nil {
			return err
		}
		var r record
		if json.Unmarshal(before, &r) != nil || r.Target != t || r.DispatchID != id {
			return errConflict
		}
		queued := r.late()
		if err = change(&r); err != nil {
			return err
		}
		r.Revision++
		after, err := json.Marshal(r)
		if err != nil {
			return err
		}
		done := r.Outcome.Status == "completed"
		mode, delay := "", int64(0)
		switch {
		case r.Receipt != "":
			mode = "ack"
		case r.late() && !queued:
			// Only once: a repeated result must not bring back one that expired.
			mode = "queue"
			if !r.Direct {
				// A normal completion has an inline first delivery. On process
				// death another replica resumes it after the HTTP timeout.
				delay = handshakeTimeout.Milliseconds()
			}
		}
		late, lists := k.late(id), lateResults(h.db, h.cfg.DeploymentID)
		if mode == "queue" {
			if err = expectLate(h.ctx, lists, late); err != nil {
				return err
			}
		}
		reply, err := lists.Run(h.ctx, saveRecord, []string{key, k.pending(), late}, late, before, after, done, mode, delay, lateLife.Milliseconds())
		if err != nil && !errors.Is(err, agenda.ErrBehind) {
			return err
		}
		status, _ := reply.(int64)
		if status == -1 {
			return errMissing
		}
		if status == 1 {
			if mode == "queue" && delay == 0 {
				h.wakeLate()
			}
			return nil
		}
	}
	return errConflict
}

// unresolved lists the calls of earlier sessions of a connection that may still
// run, those that expire first at the front.
func (h *Hub) unresolved(s *session) ([]Request, error) {
	k := h.keys(s.Target)
	now, err := h.db.Time(h.ctx).Result()
	if err != nil {
		return nil, err
	}
	key := k.pending()
	if err := h.db.ZRemRangeByScore(h.ctx, key, "-inf", strconv.FormatInt(now.UnixMilli(), 10)).Err(); err != nil {
		return nil, err
	}
	// The index has the calls of every connection of the device.
	ids, err := h.db.ZRange(h.ctx, key, 0, -1).Result()
	if err != nil {
		return nil, err
	}
	var out []Request
	for page := range slices.Chunk(ids, 128) {
		rows, err := h.db.MGet(h.ctx, page...).Result()
		if err != nil {
			return nil, err
		}
		for i, row := range rows {
			if row == nil {
				continue
			}
			var rec record
			value, ok := row.(string)
			if !ok || json.Unmarshal([]byte(value), &rec) != nil || rec.Target != s.Target || k.dispatch(rec.DispatchID) != page[i] {
				return nil, errConflict
			}
			if rec.Connection == s.link.ID && rec.SessionEpoch < s.SessionEpoch && rec.Outcome.Status != "completed" {
				// No arguments, URLs, credentials or executable offers on reconnect.
				out = append(out, Request{Target: rec.Target, DispatchID: rec.DispatchID, OperationID: rec.OperationID, ActionID: rec.ActionID, ToolCallID: rec.ToolCallID, DeadlineMS: rec.DeadlineMS})
				if len(out) == maxQueue {
					return out, nil
				}
			}
		}
	}
	return out, nil
}
