// Package fleet records which workers exist. Every worker reports its release,
// state and free slots once a second. The scheduler reads the records when it
// decides who may claim a turn, and the watchdog reads them to raise alerts.
package fleet

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
)

const (
	Interval = time.Second
	// Fresh is how long a report counts. It covers a few missed ones and is
	// much shorter than an execution lease. scheduler.lua uses the same value.
	Fresh = 5 * time.Second
	// A dead worker stays listed for a while so that alerts can name it.
	retention = 10 * time.Minute
)

type State string

const (
	Ready    State = "ready"
	Draining State = "draining"
)

type Worker struct {
	ID, Release string
	State       State
	Free        int
	Seen        time.Time
	Alive       bool
}

var release = regexp.MustCompile(`^[a-zA-Z0-9._:/@-]{0,128}$`)

// ValidRelease accepts an empty release, which turns the avoidance rule off.
func ValidRelease(id string) error {
	if !release.MatchString(id) {
		return errors.New("invalid AGENT_RUNTIME_RELEASE")
	}
	return nil
}

// The execution keys of one partition share a hash slot, and a script may only
// read keys of its own slot. Each partition therefore holds a copy.
func key(deployment string, partition int) string {
	return durable.Prefix(deployment, partition) + "workers"
}

// Key is the copy that decides claims of this turn.
func Key(deployment, turn string) string { return key(deployment, durable.Partition(turn)) }

// A record is state|free|time|release, with the clock of Redis.
var report = redis.NewScript(`
local t=redis.call("TIME")
local now=t[1]*1000+math.floor(t[2]/1000)
redis.call("HSET",KEYS[1],ARGV[1],ARGV[2].."|"..ARGV[3].."|"..now.."|"..ARGV[4])
local all=redis.call("HGETALL",KEYS[1])
for i=1,#all,2 do
  local seen=tonumber(string.match(all[i+1],"^%a+|%d+|(%d+)|") or "0")
  if now-seen>tonumber(ARGV[5]) then redis.call("HDEL",KEYS[1],all[i]) end
end
redis.call("PEXPIRE",KEYS[1],ARGV[5])
return 1`)

func Report(ctx context.Context, db *redis.Client, deployment string, w Worker) error {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	_, err := db.Pipelined(ctx, func(pipe redis.Pipeliner) error {
		for i := range durable.Partitions {
			report.Eval(ctx, pipe, []string{key(deployment, i)}, w.ID, string(w.State), max(w.Free, 0), w.Release, retention.Milliseconds())
		}
		return nil
	})
	return err
}

// Leave removes a worker that has finished all of its work.
func Leave(ctx context.Context, db *redis.Client, deployment, id string) error {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	_, err := db.Pipelined(ctx, func(pipe redis.Pipeliner) error {
		for i := range durable.Partitions {
			pipe.HDel(ctx, key(deployment, i), id)
		}
		return nil
	})
	return err
}

// List reads one copy. All copies are written together.
func List(ctx context.Context, db *redis.Client, deployment string) ([]Worker, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	var now *redis.TimeCmd
	var all *redis.MapStringStringCmd
	if _, err := db.Pipelined(ctx, func(pipe redis.Pipeliner) error {
		now, all = pipe.Time(ctx), pipe.HGetAll(ctx, key(deployment, 0))
		return nil
	}); err != nil {
		return nil, err
	}
	workers := make([]Worker, 0, len(all.Val()))
	for id, raw := range all.Val() {
		w, err := parse(id, raw)
		if err != nil {
			return nil, err
		}
		w.Alive = now.Val().Sub(w.Seen) <= Fresh
		workers = append(workers, w)
	}
	return workers, nil
}

func parse(id, raw string) (Worker, error) {
	fields := strings.SplitN(raw, "|", 4)
	if len(fields) != 4 {
		return Worker{}, fmt.Errorf("invalid record of worker %s", id)
	}
	free, err := strconv.Atoi(fields[1])
	seen, err2 := strconv.ParseInt(fields[2], 10, 64)
	if err = errors.Join(err, err2); err != nil {
		return Worker{}, fmt.Errorf("invalid record of worker %s: %w", id, err)
	}
	return Worker{ID: id, State: State(fields[0]), Free: free, Seen: time.UnixMilli(seen), Release: fields[3]}, nil
}
