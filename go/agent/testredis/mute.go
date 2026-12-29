package testredis

import (
	"context"
	"errors"

	"github.com/redis/go-redis/v9"
)

// Mute makes db a Redis that takes every change and tells nobody of it.
func Mute(db *redis.Client) { db.AddHook(Muted) }

// Muted does that to a client that a test cannot reach.
var Muted redis.Hook = mute{}

type mute struct{}

func (mute) DialHook(next redis.DialHook) redis.DialHook { return next }

func (mute) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}

func (mute) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		if cmd.Name() != "publish" {
			return next(ctx, cmd)
		}
		cmd.SetErr(errors.New("nobody is told"))
		return cmd.Err()
	}
}
