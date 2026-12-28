package watchdog

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/fleet"
	"github.com/lobehub/lobehub/go/agent/ledger"
	"github.com/lobehub/lobehub/go/loop/store"
	"github.com/lobehub/lobehub/go/loop/trace"
	"github.com/lobehub/lobehub/go/observe"
)

var builtin = []Check{
	{Name: "workers", Run: checkWorkers},
	{Name: "turns", Run: checkTurns},
	{Name: "queue", Run: checkQueue},
	{Name: "events", Every: 10 * time.Second, Run: checkEvents},
	{Name: "running", Every: time.Minute, Run: checkRecords("running")},
	{Name: "state", Every: time.Minute, Run: checkState},
	{Name: "waiting", Every: 5 * time.Minute, Run: checkRecords("waiting_for_human", "waiting_for_async_tool", "waiting_for_client")},
}

// Traces looks after recordings of turns that ended.
func Traces(db *redis.Client, deployment string) Check {
	return Check{Name: "traces", Every: time.Minute, Run: func(ctx context.Context, w *Watchdog) error {
		found, err := trace.Check(ctx, db, deployment)
		if err != nil {
			return err
		}
		w.Gauge("traces_waiting", float64(found.Waiting))
		w.Gauge("traces_overdue", float64(found.Overdue))
		w.Count("traces_requeued_total", float64(found.Closed+found.Requeued))
		if found.Overdue > 0 {
			w.Raise(ctx, "overdue", "finished traces are not written", "traces", found.Overdue, "oldest", found.Oldest.Round(time.Second))
		}
		return nil
	}}
}

// Receipts looks after late results of devices. They stay until LobeHub takes
// them.
func Receipts(db *redis.Client, deployment string) Check {
	return Check{Name: "receipts", Every: 10 * time.Second, Run: func(ctx context.Context, w *Watchdog) error {
		waiting, refused, err := device.Undelivered(ctx, db, deployment, mostTries)
		if err != nil {
			return err
		}
		w.Gauge("receipts_waiting", float64(waiting))
		w.Gauge("receipts_undelivered", float64(refused))
		if refused > 0 {
			w.Raise(ctx, "receipts", "the host does not take late results of devices", "results", refused)
		}
		return nil
	}}
}

// Memory tells how much Redis holds, and its limit where it has one. A Redis that
// evicts nothing refuses every write once it is full. A serverless service has no
// limit, and is billed by what it holds. One that does not tell is no outage: the
// numbers are missing then, instead of saying that it is empty.
func Memory(db *redis.Client) Check {
	told := true
	return Check{Name: "memory", Every: 30 * time.Second, Run: func(ctx context.Context, w *Watchdog) error {
		info, err := db.Info(ctx, "memory").Result()
		var refused redis.Error
		if err != nil && !errors.As(err, &refused) {
			return err
		}
		used, limit := memory(info)
		if used <= 0 {
			if told {
				w.Log.Warn("Redis does not tell how much memory it uses", "error", err)
			}
			told = false
			return nil
		}
		told = true
		w.Gauge("redis_used_bytes", used)
		if limit > 0 {
			w.Gauge("redis_limit_bytes", limit)
		}
		return nil
	}}
}

func memory(info string) (used, limit float64) {
	for line := range strings.Lines(info) {
		name, value, _ := strings.Cut(strings.TrimSpace(line), ":")
		switch name {
		case "used_memory":
			used, _ = strconv.ParseFloat(value, 64)
		case "maxmemory":
			limit, _ = strconv.ParseFloat(value, 64)
		}
	}
	return used, limit
}

const (
	// unclaimed is how long a turn or the deployment may be without a worker
	// before somebody should know.
	unclaimed = 30 * time.Second
	// turnPage turns of each partition are looked at in a second.
	turnPage = 64
	// walkPage turns are compared with the database at once.
	walkPage = 500
	// mostTries is how often the host may refuse an event. The last tries are a
	// minute apart.
	mostTries = 8
	// settled is how old a record is before its execution state is expected.
	settled    = time.Minute
	recordPage = 500
)

// checkWorkers raises an alert only after a while: the watchdog may have
// started before the workers.
func checkWorkers(ctx context.Context, w *Watchdog) error {
	workers, err := w.Ledger.Workers(ctx)
	if err != nil {
		return err
	}
	var ready, draining, lost, free int
	for _, worker := range workers {
		switch {
		case !worker.Alive:
			lost++
		case worker.State == fleet.Ready:
			ready++
			free += worker.Free
		default:
			draining++
		}
	}
	w.Gauge("workers_ready", float64(ready))
	w.Gauge("workers_draining", float64(draining))
	w.Gauge("workers_lost", float64(lost))
	w.Gauge("slots_free", float64(free))
	switch {
	case ready > 0:
		w.alone = time.Time{}
	case w.alone.IsZero():
		w.alone = time.Now()
	case time.Since(w.alone) >= w.patience:
		w.Raise(ctx, "no-worker", "no worker accepts turns", "draining", draining, "lost", lost)
	}
	return nil
}

// checkTurns walks all unfinished turns, a page per partition and second. It
// puts lost ones back into the queue and ends those that keep losing their
// worker. Workers do the latter too, unless there is none.
func checkTurns(ctx context.Context, w *Watchdog) error {
	c := ctx.Value(current{}).(*runner)
	var failures []error
	for partition := range durable.Partitions {
		page, next, err := w.Ledger.Check(ctx, partition, c.cursor[partition], turnPage)
		if err != nil {
			failures = append(failures, err)
			continue
		}
		c.cursor[partition] = next
		for _, turn := range page {
			if turn.Repaired {
				w.Count("requeued_turns_total", 1)
				w.Log.Warn("watchdog put a turn back into the queue", observe.OperationID, turn.Turn)
			}
			if turn.Crashes < ledger.MaxCrashes {
				continue
			}
			w.Raise(ctx, "crash-loop:"+turn.Turn, "a turn keeps losing its worker", observe.OperationID, turn.Turn, "crashes", turn.Crashes)
			if !turn.Free {
				continue
			}
			ended, err := w.Engine.Abandon(ctx, turn.Turn)
			if ended {
				w.Count("abandoned_turns_total", 1)
			}
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}

// checkState compares the execution state with the database, the other way round
// than checkRecords. A turn that waits without a limit is not due, so nobody
// would notice that its operation ended or was deleted. A worker ends it like
// any other turn. Every other turn is due sooner or later, and its worker finds
// out by itself. Turns that start or commit are among those.
func checkState(ctx context.Context, w *Watchdog) error {
	catalogs := map[string]string{}
	for partition := range durable.Partitions {
		for cursor := uint64(0); ; {
			page, next, err := w.Ledger.Walk(ctx, partition, cursor, walkPage)
			if err != nil {
				return err
			}
			var ids []string
			parked := map[string]ledger.Unfinished{}
			for _, turn := range page {
				if turn.Catalog != "" {
					catalogs[turn.Catalog] = turn.Turn
				}
				if turn.Parked && parked[turn.Turn].Turn == "" {
					ids, parked[turn.Turn] = append(ids, turn.Turn), turn
				}
			}
			if len(ids) > 0 {
				over, err := w.Store.Over(ctx, ids)
				if err != nil {
					return err
				}
				for _, id := range over {
					if woken, err := w.Ledger.Wake(ctx, parked[id]); err != nil {
						return err
					} else if woken {
						w.Count("orphaned_turns_total", 1)
						w.Log.Warn("a turn waits although its operation is over, and is ended", observe.OperationID, id)
					}
				}
			}
			if cursor = next; cursor == 0 {
				break
			}
		}
	}
	if len(catalogs) == 0 {
		return nil
	}
	gone, err := w.Ledger.KeepCatalogs(ctx, slices.Collect(maps.Keys(catalogs)))
	if len(gone) > 0 {
		w.Raise(ctx, "catalog", "unfinished turns lost their tool catalog", "catalogs", len(gone), "example", catalogs[gone[0]])
	}
	return err
}

func checkQueue(ctx context.Context, w *Watchdog) error {
	count, oldest, err := w.Ledger.Overdue(ctx, w.patience)
	if err != nil {
		return err
	}
	w.Gauge("unclaimed_turns", float64(count))
	w.Gauge("oldest_wait_seconds", oldest.Seconds())
	load, err := w.Ledger.Load(ctx)
	if err != nil {
		return err
	}
	w.Gauge("queued_turns", float64(load.Due))
	w.Gauge("queued_oldest_seconds", load.Oldest.Seconds())
	w.Gauge("unfinished_turns", float64(load.Unfinished))
	w.Gauge("unconfirmed_turns", float64(load.Unconfirmed))
	if count > 0 {
		w.Raise(ctx, "unclaimed", "turns wait for a worker", "turns", count, "oldest_seconds", int(oldest.Seconds()))
	}
	return nil
}

// checkEvents finds turns whose host does not hear what became of them.
func checkEvents(ctx context.Context, w *Watchdog) error {
	turns, err := w.Ledger.Refused(ctx, mostTries, 1000)
	if err != nil {
		return err
	}
	w.Gauge("undelivered_turns", float64(len(turns)))
	if len(turns) > 0 {
		w.Raise(ctx, "undelivered", "events of runs are not delivered, to the host or to the gateway", "turns", len(turns), "example", turns[0])
	}
	return nil
}

// checkRecords compares the database with the execution state. A turn that no
// worker ever had is started again by LobeHub, which has what a start needs. One
// that lost its state cannot go on, and nobody else would end it.
func checkRecords(statuses ...string) func(context.Context, *Watchdog) error {
	return func(ctx context.Context, w *Watchdog) error {
		before, unstarted, example := time.Now().Add(-settled), 0, ""
		var failures []error
		for _, status := range statuses {
			after := store.Unfinished{}
			for {
				page, err := w.Store.Unfinished(ctx, w.Ledger.Deployment(), status, before, after, recordPage)
				if err != nil {
					return err
				}
				if len(page) == 0 {
					break
				}
				after = page[len(page)-1]
				ids, epochs := make([]string, len(page)), map[string]int64{}
				for i, turn := range page {
					ids[i], epochs[turn.ID] = turn.ID, turn.Epoch
				}
				missing, err := w.Ledger.Missing(ctx, ids)
				if err != nil {
					return err
				}
				for _, id := range missing {
					if epochs[id] == 0 {
						unstarted++
						example = id
						continue
					}
					// It reads the record again: the turn may just have ended.
					lost, err := w.Engine.Lost(ctx, id)
					if err == nil && lost {
						w.Count("lost_turns_total", 1)
						w.Raise(ctx, "lost:"+id, "a turn has no execution state and is ended", observe.OperationID, id, "status", status)
						_, err = w.Engine.Abandon(ctx, id)
					}
					failures = append(failures, err)
				}
			}
		}
		w.Gauge("unstarted_turns_"+statuses[0], float64(unstarted))
		if unstarted > 0 {
			w.Raise(ctx, "unstarted", "turns were recorded and not started", "turns", unstarted, "example", example)
		}
		return errors.Join(failures...)
	}
}
