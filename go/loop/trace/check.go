package trace

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/agenda"
	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/keys"
	"github.com/lobehub/lobehub/go/agent/ledger"
)

const (
	// quiet is how long a recording has to be left alone before anyone asks
	// whether its turn still exists.
	quiet = time.Minute
	// Overdue is when a finished trace should have been written.
	Overdue = 5 * time.Minute
	// mostBytes is how much all traces may keep in Redis. Beyond that the turns
	// record nothing for pauseTime, or as long as the next checks say the same.
	mostBytes = 1 << 30
	pauseTime = 2 * time.Minute
	// leftover is how long a record stays that nobody looks after.
	leftover = 24 * time.Hour
	// checkPage is how many traces are looked at together.
	checkPage = 256
)

// Report counts the turns that ended and have no finished trace yet.
type Report struct {
	// Closed are recordings whose turn was gone.
	Closed int
	// Requeued are pieces of work that nobody was going to do.
	Requeued int
	// Waiting are all of them, Overdue those that wait for more than 5 minutes.
	Waiting, Overdue int
	// Oldest is how long the first one waits.
	Oldest time.Duration
	// Bytes is what all traces keep in Redis. Paused is set when that is too much.
	Bytes  int64
	Paused bool
}

// Check finds recordings that nobody would ever finish, and lets the workers
// finish them. It only needs Redis, can be repeated, and any number of processes
// can run it at the same time.
func Check(ctx context.Context, db *redis.Client, deployment string) (Report, error) {
	c := checker{Book: ledger.Lists(db, deployment), deployment: deployment, seen: map[string]bool{}}
	var err error
	if c.now, err = db.Time(ctx).Result(); err != nil {
		return c.Report, err
	}
	// A trace is on one of these as long as it has a record.
	for _, list := range []string{"open", "ended", "expiry"} {
		for from := int64(0); ; from += checkPage {
			page, err := c.Page(ctx, list, from, checkPage)
			if err == nil {
				err = c.look(ctx, list, page)
			}
			if err != nil {
				return c.Report, err
			}
			if len(page) < checkPage {
				break
			}
		}
	}
	if c.Bytes > mostBytes {
		c.Paused = true
		err = db.Set(ctx, ledger.PausedKey(deployment), 1, pauseTime).Err()
	}
	return c.Report, err
}

type checker struct {
	agenda.Book
	Report
	deployment string
	now        time.Time
	// seen has the traces that were counted.
	seen map[string]bool
}

var allLists = []string{"open", "ended", "final", "upload", "expiry"}

// look repairs the lists that these traces are on.
func (c *checker) look(ctx context.Context, list string, page []agenda.Item) error {
	seen := make([]agenda.Seen, 0, len(allLists)*len(page))
	for _, one := range page {
		record := ledger.TraceKeys(c.deployment, one.Member)[0]
		for _, name := range allLists {
			seen = append(seen, agenda.Seen{List: name, Record: record, Member: one.Member})
		}
	}
	// The lists come first: whatever changes from here on does not count as lost.
	if err := c.Look(ctx, seen); err != nil {
		return err
	}
	records := make([]*redis.SliceCmd, len(page))
	read, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	if _, err := c.DB.Pipelined(read, func(p redis.Pipeliner) error {
		for i, one := range page {
			records[i] = p.HMGet(read, ledger.TraceKeys(c.deployment, one.Member)[0], "about", "bytes", "end", "purging")
		}
		return nil
	}); err != nil {
		return err
	}
	var known []agenda.Seen
	var fading []string
	for i, one := range page {
		row, age := records[i].Val(), c.now.Sub(one.Time())
		if row[0] == nil && age < quiet {
			continue // It is on the list before it has a record.
		}
		known = append(known, seen[i*len(allLists):(i+1)*len(allLists)]...)
		if row[0] == nil {
			continue
		}
		if row[2] != nil || row[3] != nil {
			fading = append(fading, one.Member)
		}
		if !c.seen[one.Member] {
			c.seen[one.Member] = true
			text, _ := row[1].(string)
			bytes, _ := strconv.ParseInt(text, 10, 64)
			c.Bytes += bytes
		}
		switch {
		case list == "open" && age >= quiet:
			closed, err := run(ctx, c.DB, c.deployment, sealScript, one.Member).Int()
			if err != nil {
				return err
			}
			c.Closed += closed
		case list == "ended":
			c.Waiting++
			c.Oldest = max(c.Oldest, age)
			if age > Overdue {
				c.Overdue++
			}
		}
	}
	late, err := c.Correct(ctx, known...)
	c.Requeued += len(late)
	if err != nil || len(fading) == 0 {
		return err
	}
	renew, stop := context.WithTimeout(ctx, durable.Timeout)
	defer stop()
	_, err = c.DB.Pipelined(renew, func(p redis.Pipeliner) error {
		for _, turn := range fading {
			for _, key := range ledger.TraceKeys(c.deployment, turn) {
				p.PExpire(renew, key, leftover)
			}
		}
		return nil
	})
	return err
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
		// One look is enough for all workers.
		err := s.db.SetArgs(s.life, keys.Of(keys.Trace, s.deployment, "checked"), 1, redis.SetArgs{Mode: "NX", TTL: s.checking * 9 / 10}).Err()
		if errors.Is(err, redis.Nil) || err != nil {
			continue
		}
		report, err := Check(s.life, s.db, s.deployment)
		if err != nil {
			continue
		}
		if report.Overdue > 0 {
			s.log.Error("finished traces are not written", "overdue", report.Overdue, "oldest", report.Oldest.Round(time.Second))
		}
		if report.Paused {
			s.log.Error("traces take too much room and are not recorded for now", "bytes", report.Bytes)
		}
	}
}
