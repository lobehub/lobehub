// Package fleet records which workers exist. Every worker reports its release,
// its state and whether it takes another turn once a second. The scheduler reads
// the records when it decides who may claim a turn, and the watchdog reads them
// to raise alerts.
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

	"github.com/lobehub/lobehub/go/internal/redisdb"
)

const (
	Interval = time.Second
	// Fresh is how long a report counts. It covers a few missed ones and is
	// much shorter than an execution lease.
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
	// Accepts is set while it has room for another turn.
	Accepts bool
	Seen    time.Time
	Alive   bool
}

var release = regexp.MustCompile(`^[a-zA-Z0-9._:/@-]{0,128}$`)

// ValidRelease accepts an empty release, which turns the avoidance rule off.
func ValidRelease(id string) error {
	if !release.MatchString(id) {
		return errors.New("invalid AGENT_RUNTIME_RELEASE")
	}
	return nil
}

// key holds all workers of a deployment. Each reads it when it reports, and
// says with every claim what it knows.
func key(deployment string) string { return redisdb.Of(redisdb.Exec, deployment, "workers") }

// A record is state|free|time|release, with the clock of Redis. Free was the
// number of turns that fit in, and is 0 or 1 now: workers and watchdogs of two
// versions read each other's records during a release.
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
return {now,all}`)

// Report records a worker and returns all of them.
func Report(ctx context.Context, db *redis.Client, deployment string, w Worker) ([]Worker, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	free := 0
	if w.Accepts {
		free = 1
	}
	reply, err := report.Run(ctx, db, []string{key(deployment)}, w.ID, string(w.State), free, w.Release, retention.Milliseconds()).Slice()
	if err != nil {
		return nil, err
	}
	now, _ := reply[0].(int64)
	all, _ := reply[1].([]any)
	records := map[string]string{}
	for i := 0; i+1 < len(all); i += 2 {
		id, _ := all[i].(string)
		records[id], _ = all[i+1].(string)
	}
	return workers(records, time.UnixMilli(now))
}

// Leave removes a worker that has finished all of its work.
func Leave(ctx context.Context, db *redis.Client, deployment, id string) error {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	return db.HDel(ctx, key(deployment), id).Err()
}

func List(ctx context.Context, db *redis.Client, deployment string) ([]Worker, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	now, err := db.Time(ctx).Result()
	if err != nil {
		return nil, err
	}
	all, err := db.HGetAll(ctx, key(deployment)).Result()
	if err != nil {
		return nil, err
	}
	return workers(all, now)
}

func workers(records map[string]string, now time.Time) ([]Worker, error) {
	out := make([]Worker, 0, len(records))
	for id, raw := range records {
		w, err := parse(id, raw)
		if err != nil {
			return nil, err
		}
		w.Alive = now.Sub(w.Seen) <= Fresh
		out = append(out, w)
	}
	return out, nil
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
	return Worker{ID: id, State: State(fields[0]), Accepts: free > 0, Seen: time.UnixMilli(seen), Release: fields[3]}, nil
}
