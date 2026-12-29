// Package tracing keeps the diagnostic record of turns: every request, answer and
// tool result, in the format of the traces of the previous engine.
//
// The engine hands over the parts of a step. They are saved in Redis together
// with the state they describe. A background worker moves them to a bucket for
// recordings, in segments that never change, with an index that finds one step
// without reading the others. When the turn has ended, another worker writes
// the whole trace as one file to the bucket and path that the previous engine
// used. Then the recording is deleted, that file stays.
//
// Any process can do any of this work. A worker that dies is replaced when its
// lease runs out, and an outage of either bucket delays traces but no turn.
package tracing

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/klauspost/compress/zstd"
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
)

type Config struct {
	Redis      *redis.Client
	Deployment string
	// Recordings is for turns that go on and is cleaned up. Snapshots gets the
	// finished traces and is only written to. FromEnv reads both.
	Recordings, Snapshots Bucket
	// Finished returns the path of the finished trace that the database names for
	// a turn, or nothing unless the turn exists and has ended.
	Finished func(ctx context.Context, turn string) (path string, err error)
	Log      *slog.Logger
	// Worked hears how each upload and each final write went, unless it is nil.
	Worked func(work string, took time.Duration, err error)
	// Recheck replaces the hour after which the place of a deleted recording is
	// looked at again, for tests.
	Recheck time.Duration
}

const recheck = time.Hour

// Service records turns and does the background work.
type Service struct {
	db         *redis.Client
	deployment string
	log        *slog.Logger
	now        func() time.Time
	finished   func(ctx context.Context, turn string) (string, error)
	worked     func(work string, took time.Duration, err error)

	recordings *segments
	snapshots  *snapshots
	bodies     bodies

	uploadLease, writeLease time.Duration
	// recheck is when the place of a deleted recording is looked at again.
	recheck time.Duration
	// checking is how often this process looks for work that nobody does.
	checking time.Duration

	// stop ends the search for work, abort the work itself.
	stop    chan struct{}
	life    context.Context
	abort   context.CancelFunc
	staging chan struct{}

	mu      sync.Mutex
	stopped bool
	running sync.WaitGroup
}

func New(c Config) (*Service, error) {
	if c.Redis == nil || c.Deployment == "" || c.Finished == nil {
		return nil, errors.New("traces need Redis, the name of the deployment and the database")
	}
	if err := checkPair(&c.Recordings, &c.Snapshots); err != nil {
		return nil, err
	}
	if c.Log == nil {
		c.Log = slog.Default()
	}
	if c.Worked == nil {
		c.Worked = func(string, time.Duration, error) {}
	}
	if c.Recheck == 0 {
		c.Recheck = recheck
	}
	s := &Service{
		db: c.Redis, deployment: c.Deployment, log: c.Log, now: time.Now, finished: c.Finished, worked: c.Worked,
		recordings: newSegments(c.Recordings), bodies: bodies{places: make(chan struct{}, bodyUploads)},
		snapshots:   &snapshots{client: c.Snapshots.open(), bucket: aws.String(c.Snapshots.Name)},
		uploadLease: 2 * time.Minute, writeLease: time.Minute, recheck: c.Recheck, checking: 30 * time.Second,
		stop: make(chan struct{}), staging: make(chan struct{}, 2),
	}
	s.life, s.abort = context.WithCancel(context.Background())
	return s, nil
}

// begin does something in the background, unless the service has stopped.
func (s *Service) begin(work func()) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.stopped {
		s.running.Go(work)
	}
	return !s.stopped
}

// Run does the background work until the context ends or Drain is called.
func (s *Service) Run(ctx context.Context) {
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		return
	}
	s.running.Add(1)
	s.mu.Unlock()
	defer s.running.Done()
	defer context.AfterFunc(ctx, s.abort)()
	var loops sync.WaitGroup
	defer loops.Wait()
	loops.Go(func() { s.work(uploaders, 250*time.Millisecond, s.ship, "upload", "expiry") })
	loops.Go(func() { s.work(writers, 500*time.Millisecond, s.writeBack, "final") })
	loops.Go(s.check)
}

// Drain takes no more work and waits for what is under way. When the context
// ends first, that work is given up and another process repeats it.
func (s *Service) Drain(ctx context.Context) {
	s.mu.Lock()
	if !s.stopped {
		s.stopped = true
		close(s.stop)
	}
	s.mu.Unlock()
	defer context.AfterFunc(ctx, s.abort)()
	s.running.Wait()
}

// work carries out what is due with a few workers. Slow storage for one turn
// holds up neither the other turns nor the other kind of work.
func (s *Service) work(most int, every time.Duration, do func(context.Context, string) error, lists ...string) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	var jobs sync.WaitGroup
	defer jobs.Wait()
	done, active := make(chan string, most), map[string]bool{}
	for {
		select {
		case <-s.stop:
			return
		case <-s.life.Done():
			return
		case turn := <-done:
			delete(active, turn)
			continue
		case <-tick.C:
		}
		if len(active) >= most {
			continue
		}
		turns, err := s.due(s.life, lists...)
		if err != nil {
			if s.life.Err() == nil {
				s.log.Warn("the traces that are due could not be read", "error", err)
			}
			continue
		}
		// In any order, so that the workers do not all want the same ones.
		for turn, seen := range turns {
			if len(active) >= most {
				break
			}
			if active[turn] {
				continue
			}
			active[turn] = true
			jobs.Go(func() {
				// The work logs its own failures and is due again.
				_ = do(s.life, turn)
				// The lists may have shown it by mistake.
				_, _ = state.Lists(s.db, s.deployment).Correct(s.life, seen...)
				done <- turn
			})
		}
	}
}

var (
	// Segments are written once and read rarely, but the turn waits for the
	// encoding of a step.
	encoder, _ = zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedFastest))
	decoder, _ = zstd.NewReader(nil, zstd.WithDecoderConcurrency(0), zstd.WithDecoderMaxMemory(1<<30))
)

func compress(raw []byte) []byte { return encoder.EncodeAll(raw, nil) }

func decompress(body []byte) ([]byte, error) {
	raw, err := decoder.DecodeAll(body, nil)
	if err != nil {
		return nil, errCorrupt
	}
	return raw, nil
}
