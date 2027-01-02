package testredis

import (
	"context"
	"testing"

	"github.com/redis/go-redis/v9"
)

// Clean removes everything of a deployment after the test. The keys are in many
// hash slots, so each has a command of its own.
func Clean(t testing.TB, db *redis.Client, deployment string) {
	t.Helper()
	t.Cleanup(func() {
		ctx := context.Background()
		found := Names(t, db, deployment)
		_, _ = db.Pipelined(ctx, func(p redis.Pipeliner) error {
			for _, key := range found {
				p.Del(ctx, key)
			}
			return nil
		})
	})
}

// Names returns the keys of a deployment.
func Names(t testing.TB, db *redis.Client, deployment string) []string {
	t.Helper()
	found, err := db.Keys(context.Background(), "agent:*:"+deployment+":*").Result()
	if err != nil && context.Cause(t.Context()) == nil {
		t.Fatal(err)
	}
	return found
}

// Due makes a member of a list due at a time in ms, as if that had passed: its
// record says so, and the list. Without a record the list is wrong.
func Due(t testing.TB, db *redis.Client, list, name, record, member string, at int64) {
	t.Helper()
	ctx := context.Background()
	if db.Exists(ctx, record).Val() == 1 {
		if err := db.HSet(ctx, record, "at:"+name, at).Err(); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.ZAdd(ctx, list, redis.Z{Score: float64(at), Member: member}).Err(); err != nil {
		t.Fatal(err)
	}
}
