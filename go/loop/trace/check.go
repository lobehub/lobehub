package trace

import (
	"context"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/ledger"
)

const (
	// quiet is how long a recording has to be left alone before anyone asks
	// whether its turn still exists.
	quiet = time.Minute
	// Overdue is when a finished trace should have been written.
	Overdue = 5 * time.Minute
)

// Report counts the turns that ended and have no finished trace yet.
type Report struct {
	// Closed are recordings whose turn was gone.
	Closed int
	// Requeued are final writes that nobody was going to do.
	Requeued int
	// Waiting are all of them, Overdue those that wait for more than 5 minutes.
	Waiting, Overdue int
	// Oldest is how long the first one waits.
	Oldest time.Duration
}

// Check finds recordings that nobody would ever finish, and lets the workers
// finish them. It only needs Redis, can be repeated, and any number of processes
// can run it at the same time.
func Check(ctx context.Context, db *redis.Client, deployment string) (Report, error) {
	var out Report
	now, err := db.Time(ctx).Result()
	if err != nil {
		return out, err
	}
	for p := range durable.Partitions {
		sets := ledger.TraceIndex(deployment, p)
		idle, err := db.ZRangeArgs(ctx, redis.ZRangeArgs{Key: sets[openSet], Start: "-inf", Stop: now.Add(-quiet).UnixMilli(), ByScore: true, Count: 256}).Result()
		if err != nil {
			return out, err
		}
		for _, turn := range idle {
			closed, err := run(ctx, db, deployment, sealScript, turn).Int()
			if err != nil {
				return out, err
			}
			out.Closed += closed
		}
		const most = 512
		for from := int64(0); ; from += most {
			waiting, err := db.ZRangeWithScores(ctx, sets[endedSet], from, from+most-1).Result()
			if err != nil {
				return out, err
			}
			again := make([]redis.Z, len(waiting))
			for i, one := range waiting {
				since := now.Sub(time.UnixMilli(int64(one.Score)))
				out.Waiting++
				out.Oldest = max(out.Oldest, since)
				if since > Overdue {
					out.Overdue++
				}
				again[i] = redis.Z{Member: one.Member, Score: float64(now.UnixMilli())}
			}
			if len(again) > 0 {
				// A turn that is due already keeps its time.
				added, err := db.ZAddNX(ctx, sets[finalSet], again...).Result()
				if err != nil {
					return out, err
				}
				out.Requeued += int(added)
			}
			if len(waiting) < most {
				break
			}
		}
	}
	return out, nil
}

func (s *Service) check() {
	tick := time.NewTicker(s.checking)
	defer tick.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-s.life.Done():
			return
		case <-tick.C:
		}
		report, err := Check(s.life, s.db, s.deployment)
		if err != nil {
			continue
		}
		if report.Overdue > 0 {
			s.log.Error("finished traces are not written", "overdue", report.Overdue, "oldest", report.Oldest.Round(time.Second))
		}
	}
}
