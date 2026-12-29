package engine_test

import (
	"context"
	"log/slog"
	"testing"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/loop/engine"
	"github.com/lobehub/lobehub/go/loop/trace"
	"github.com/lobehub/lobehub/go/loop/trace/s3test"
)

// The trace package uses the engine, so its tests cannot use it directly.
func init() {
	engine.Tracing = func(t *testing.T, db *redis.Client, deployment string) (engine.Recorder, func() []byte) {
		recordings, snapshots := s3test.New(t, "recordings"), s3test.New(t, "files")
		snapshots.R2 = true
		bucket := func(s *s3test.Server) trace.Bucket {
			return trace.Bucket{Endpoint: s.URL, Region: "auto", Name: s.Bucket, AccessKeyID: "id", SecretAccessKey: "secret", PathStyle: true}
		}
		s, err := trace.New(trace.Config{Redis: db, Deployment: deployment, Recordings: bucket(recordings), Snapshots: bucket(snapshots), Finished: func(context.Context, string) (string, error) { return "", nil }, Log: slog.New(slog.DiscardHandler)})
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() { s.Run(ctx); close(done) }()
		t.Cleanup(func() { cancel(); <-done })
		return s, func() []byte { return snapshots.Body("agent-traces/agt/tpc/op.json.zst") }
	}
}
