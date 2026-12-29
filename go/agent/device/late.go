package device

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/agenda"
	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/keys"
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

// lateResults has the list of the results that go to LobeHub on their own. A
// result is on it before it is recorded, so nobody has to look for lost ones.
func lateResults(db *redis.Client, deployment string) agenda.Book {
	return agenda.Book{DB: db, Key: func(list string) string { return keys.Of(keys.Device, deployment, list) }}
}

// lateLife is how long a late result stays that nobody looks after. Whoever tries
// to deliver it renews that, and so does the watchdog.
const lateLife = 24 * time.Hour

// expectTime is when somebody looks whether an expected result was recorded.
const expectTime = time.Minute

func expectLate(ctx context.Context, lists agenda.Book, late string) error {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	now, err := lists.DB.Time(ctx).Result()
	if err != nil {
		return err
	}
	return lists.DB.ZAddNX(ctx, lists.Key("due"), redis.Z{Score: float64(now.Add(expectTime).UnixMilli()), Member: late}).Err()
}

// Only one replica delivers a callback at a time. The lease is deliberately
// independent of device session ownership. A failed sender never deletes the
// callback, including after the original dispatch has expired.
var leaseReceipt = agenda.Script("", `
local raw = redis.call('HGET', KEYS[1], 'result')
if not raw then return nil end
if tonumber(redis.call('HGET', KEYS[1], 'until') or '0') > now then return nil end
if ARGV[3] ~= '1' and (due(KEYS[1], 'due') or 0) > now then return nil end
redis.call('HSET', KEYS[1], 'until', now + ARGV[2], 'lease', ARGV[1])
remind(KEYS[1], 'due', now + ARGV[2])
return raw
`)

const (
	receiptDelay    = 750 * time.Millisecond
	maxReceiptDelay = 5 * time.Minute
)

// A failed delivery waits twice as long each time. The callback itself stays
// until the host answers.
var finishReceipt = agenda.Script("", `
if redis.call('HGET', KEYS[1], 'lease') ~= ARGV[1] then return 0 end
redis.call('HDEL', KEYS[1], 'lease', 'until')
if ARGV[2] ~= '' then
  local failures = redis.call('HINCRBY', KEYS[1], 'failures', 1)
  redis.call('PEXPIRE', KEYS[1], ARGV[4])
  remind(KEYS[1], 'due', now + math.min(tonumber(ARGV[2]) * 2 ^ math.min(failures - 1, 30), tonumber(ARGV[3])))
else
  dismiss(KEYS[1], 'due')
  redis.call('DEL', KEYS[1])
end
return 1
`)

// deliverReceipt sends a late result unless somebody else does. Without now it
// must be due.
func (h *Hub) deliverReceipt(late string, now bool) (string, bool) {
	token := rand.Text()
	lists := lateResults(h.db, h.cfg.DeploymentID)
	reply, err := lists.Run(h.ctx, leaseReceipt, []string{late}, late, token, (handshakeTimeout + 2*durable.Timeout).Milliseconds(), now)
	if err != nil && !errors.Is(err, agenda.ErrBehind) {
		return "retry", false
	}
	raw, ok := reply.(string)
	var rec record
	if !ok || json.Unmarshal([]byte(raw), &rec) != nil || h.keys(rec.Target).late(rec.DispatchID) != late || rec.Outcome.Status != "completed" {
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
	ctx, cancel := context.WithTimeout(context.WithoutCancel(h.ctx), 2*durable.Timeout)
	defer cancel()
	_, _ = lists.Run(ctx, finishReceipt, []string{late}, late, token, delay, maxReceiptDelay.Milliseconds(), lateLife.Milliseconds())
	return state, true
}

func (h *Hub) deliverNow(r record) string {
	state, _ := h.deliverReceipt(h.keys(r.Target).late(r.DispatchID), true)
	return state
}

// lateBatch is how many late results one look at the list takes.
const lateBatch = 64

func (h *Hub) deliverLate() {
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	lists := lateResults(h.db, h.cfg.DeploymentID)
	for {
		for h.ctx.Err() == nil {
			due, err := lists.Due(h.ctx, "due", lateBatch)
			if err != nil {
				break
			}
			sent := 0
			for _, one := range due {
				if _, ok := h.deliverReceipt(one.Member, false); ok {
					sent++
				} else if h.ctx.Err() == nil {
					// Somebody else has it, or it was never recorded.
					_, _ = lists.Correct(h.ctx, agenda.Seen{List: "due", Record: one.Member, Member: one.Member, At: one.At})
				}
			}
			if sent == 0 {
				break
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
// them that it refused at least that often. It also repairs their list, and keeps
// the results that are on it.
func Undelivered(ctx context.Context, db *redis.Client, deployment string, tries int) (waiting, refused int, err error) {
	lists := lateResults(db, deployment)
	err = lists.Each(ctx, "due", 500, func(found []agenda.Item) error {
		records := make([]*redis.SliceCmd, len(found))
		read, cancel := context.WithTimeout(ctx, durable.Timeout)
		defer cancel()
		if _, err := db.Pipelined(read, func(p redis.Pipeliner) error {
			for i, one := range found {
				records[i] = p.HMGet(read, one.Member, "at:due", "failures")
				p.PExpire(read, one.Member, lateLife)
			}
			return nil
		}); err != nil {
			return err
		}
		var wrong []agenda.Seen
		for i, r := range records {
			at, recorded := r.Val()[0].(string)
			if !recorded {
				// It may be about to be recorded until its time comes.
				continue
			}
			waiting++
			failures, _ := r.Val()[1].(string)
			if n, _ := strconv.Atoi(failures); n >= tries {
				refused++
			}
			if one := found[i]; at != one.At {
				wrong = append(wrong, agenda.Seen{List: "due", Record: one.Member, Member: one.Member, At: one.At})
			}
		}
		_, err := lists.Correct(ctx, wrong...)
		return err
	})
	if err != nil {
		return 0, 0, err
	}
	return waiting, refused, nil
}
