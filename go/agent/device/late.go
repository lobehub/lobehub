package device

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
)

func (h *Hub) detach(r record) error {
	if r.Detached || r.Receipt != "" || r.Outcome.Status == "pending" {
		return nil
	}
	return h.update(r.Target, r.DispatchID, func(cur *record) error {
		if cur.Digest != r.Digest || cur.SessionEpoch != r.SessionEpoch {
			return errConflict
		}
		cur.Detached = true
		return nil
	})
}

func (h *Hub) wakeLate() {
	select {
	case h.late <- struct{}{}:
	default:
	}
}

// Only one replica delivers a callback at a time. The lease is deliberately
// independent of device session ownership. A failed sender never deletes the
// callback, including after the original dispatch has expired.
var leaseReceipt = redis.NewScript(redisNow + `
local key = ARGV[1]
if key == '' then
  key = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now, 'LIMIT', 0, 1)[1]
  if not key then return nil end
end
local raw = redis.call('HGET', KEYS[1], key)
if not raw then return nil end
local untilMs = tonumber(redis.call('HGET', KEYS[3], key) or '0')
if untilMs > now then return nil end
redis.call('HSET', KEYS[3], key, now + ARGV[3])
redis.call('HSET', KEYS[4], key, ARGV[2])
redis.call('ZADD', KEYS[2], now + ARGV[3], key)
return {key,raw}
`)

const (
	receiptDelay    = 750 * time.Millisecond
	maxReceiptDelay = 5 * time.Minute
)

// A failed delivery waits twice as long each time. The callback itself stays
// until the host answers.
var finishReceipt = redis.NewScript(redisNow + `
if redis.call('HGET', KEYS[4], ARGV[1]) ~= ARGV[2] then return 0 end
redis.call('HDEL', KEYS[3], ARGV[1])
redis.call('HDEL', KEYS[4], ARGV[1])
if ARGV[3] ~= '' and redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then
  local failures = redis.call('HINCRBY', KEYS[5], ARGV[1], 1)
  local delay = math.min(tonumber(ARGV[3]) * 2 ^ math.min(failures - 1, 30), tonumber(ARGV[4]))
  redis.call('ZADD', KEYS[2], now + delay, ARGV[1])
else
  redis.call('HDEL', KEYS[5], ARGV[1])
  redis.call('HDEL', KEYS[1], ARGV[1])
  redis.call('ZREM', KEYS[2], ARGV[1])
end
return 1
`)

func (h *Hub) deliverReceipt(prefix, direct string) (string, bool) {
	token := rand.Text()
	keys := []string{prefix + "callbacks", prefix + "due", prefix + "leased", prefix + "leases", prefix + "retries"}
	res, err := leaseReceipt.Run(h.ctx, h.db, keys, direct, token, (handshakeTimeout + 2*durable.Timeout).Milliseconds()).Slice()
	if err != nil || len(res) != 2 {
		return "retry", false
	}
	key, ok := res[0].(string)
	raw, valid := res[1].(string)
	var rec record
	if !ok || !valid || json.Unmarshal([]byte(raw), &rec) != nil || h.keys(rec.Target).dispatch(rec.DispatchID) != key || rec.Outcome.Status != "completed" {
		return "retry", false
	}
	state := h.deliver(rec, rec.Outcome.Result)
	delay := ""
	switch state {
	case "retry":
		delay = strconv.FormatInt(receiptDelay.Milliseconds(), 10)
	case "unauthorized":
		// Every receipt is refused until the deployment is fixed.
		slog.Error("host refused the gateway receipt token")
		state, delay = "retry", strconv.FormatInt(maxReceiptDelay.Milliseconds(), 10)
	}
	// Return a failed callback to the pool during graceful drain too. A
	// hard crash is recovered through the lease deadline.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(h.ctx), durable.Timeout)
	defer cancel()
	_, _ = finishReceipt.Run(ctx, h.db, keys, key, token, delay, maxReceiptDelay.Milliseconds()).Int()
	return state, true
}

func (h *Hub) deliverNow(r record) string {
	k := h.keys(r.Target)
	state, _ := h.deliverReceipt(k.partition, k.dispatch(r.DispatchID))
	return state
}

func (h *Hub) deliverLate() {
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for {
		for i := 0; i < durable.Partitions && h.ctx.Err() == nil; i++ {
			for range 8 {
				if _, ok := h.deliverReceipt(h.partition(i), ""); !ok {
					break
				}
			}
		}
		select {
		case <-h.ctx.Done():
			return
		case <-h.late:
		case <-tick.C:
		}
	}
}

// Undelivered counts the late results that wait for LobeHub, and those among
// them that it refused at least that often.
func Undelivered(ctx context.Context, db *redis.Client, deployment string, tries int) (waiting, refused int, err error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	var counts [durable.Partitions]*redis.IntCmd
	var retries [durable.Partitions]*redis.StringSliceCmd
	if _, err = db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i := range durable.Partitions {
			prefix := durable.Prefix(deployment, i) + "device:"
			counts[i], retries[i] = p.HLen(ctx, prefix+"callbacks"), p.HVals(ctx, prefix+"retries")
		}
		return nil
	}); err != nil {
		return 0, 0, err
	}
	for i := range durable.Partitions {
		waiting += int(counts[i].Val())
		for _, failures := range retries[i].Val() {
			if n, _ := strconv.Atoi(failures); n >= tries {
				refused++
			}
		}
	}
	return waiting, refused, nil
}
