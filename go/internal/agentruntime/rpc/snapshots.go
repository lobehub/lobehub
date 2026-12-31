package rpc

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// A snapshot lives this long after it was written or read last, as in the
	// previous engine.
	snapshotTTL = time.Hour
	// snapshotBatch is how many are read at once: one can have 500 KB.
	snapshotBatch = 16
	// largeSnapshot is what one may have to be read with others when the reply has
	// a limit.
	largeSnapshot = snapshotBytes / snapshotBatch
)

// readUnlessLarge returns only the length of a snapshot that is larger than
// ARGV[2], so that a batch has a limit too.
const readUnlessLarge = `
local text = redis.call('GETEX', KEYS[1], 'EX', ARGV[1])
if text and #text > tonumber(ARGV[2]) then return #text end
return text`

// Snapshots keeps what each request added to the context, by user and answer.
type Snapshots struct {
	db         *redis.Client
	deployment string
}

func NewSnapshots(db *redis.Client, deployment string) *Snapshots {
	return &Snapshots{db: db, deployment: deployment}
}

func (s *Snapshots) key(user, id string) string {
	return redisdb.Of(redisdb.Context, s.deployment, user, id)
}

// Read returns the snapshots as they are stored. It ends early once they are
// larger than most, and returns how many IDs it looked at.
func (s *Snapshots) Read(ctx context.Context, user string, ids []string, most int) (found map[string]string, looked int, err error) {
	found = map[string]string{}
	size := 0
	for looked < len(ids) && (most == 0 || size < most) {
		batch := ids[looked:min(looked+snapshotBatch, len(ids))]
		read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
		replies, err := s.db.Pipelined(read, func(p redis.Pipeliner) error {
			for _, id := range batch {
				if most > 0 {
					p.Eval(read, readUnlessLarge, []string{s.key(user, id)}, int(snapshotTTL.Seconds()), largeSnapshot)
				} else {
					p.GetEx(read, s.key(user, id), snapshotTTL)
				}
			}
			return nil
		})
		cancel()
		if err != nil && !errors.Is(err, redis.Nil) {
			return nil, 0, err
		}
		for i, reply := range replies {
			if most > 0 && size >= most {
				// The reply must not grow far beyond its limit. The rest of the batch is
				// read again.
				break
			}
			looked++
			var text string
			var err error
			switch reply := reply.(type) {
			case *redis.StringCmd:
				text, err = reply.Result()
			case *redis.Cmd:
				if _, large := reply.Val().(int64); large {
					text, err = s.readOne(ctx, user, batch[i])
				} else {
					text, err = reply.Text()
				}
			}
			if errors.Is(err, redis.Nil) {
				continue
			}
			if err != nil {
				return nil, 0, err
			}
			found[batch[i]] = text
			size += len(text)
		}
	}
	return found, looked, nil
}

func (s *Snapshots) readOne(ctx context.Context, user, id string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	return s.db.GetEx(ctx, s.key(user, id), snapshotTTL).Result()
}

func (s *Snapshots) Load(ctx context.Context, user string, ids []string) (map[string]*js.Object, error) {
	found, _, err := s.Read(ctx, user, ids, 0)
	if err != nil {
		return nil, err
	}
	out := make(map[string]*js.Object, len(found))
	for id, text := range found {
		if out[id], err = object(text); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Snapshots) Commit(ctx context.Context, user, id string, snapshot *js.Object) (*js.Object, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	first, err := s.db.SetArgs(ctx, s.key(user, id), js.Stringify(snapshot), redis.SetArgs{Mode: "NX", Get: true, TTL: snapshotTTL}).Result()
	if errors.Is(err, redis.Nil) {
		return snapshot, nil
	}
	if err != nil {
		return nil, err
	}
	return object(first)
}

func (s *Snapshots) Replace(ctx context.Context, user, id string, snapshot *js.Object) error {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	err := s.db.SetArgs(ctx, s.key(user, id), js.Stringify(snapshot), redis.SetArgs{Mode: "XX", TTL: snapshotTTL}).Err()
	if errors.Is(err, redis.Nil) {
		return nil
	}
	return err
}

func object(text string) (*js.Object, error) {
	value, err := js.Parse(text)
	if err == nil && js.AsObject(value) == nil {
		err = errors.New("not an object")
	}
	if err != nil {
		return nil, fmt.Errorf("context snapshot: %w", err)
	}
	return js.AsObject(value), nil
}
