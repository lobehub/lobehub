package tracing

import (
	"context"
	"crypto/rand"
	"embed"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agenda"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

const (
	uploaders = 4
	writers   = 2
)

//go:embed lua
var sources embed.FS

func script(name string) *redis.Script {
	read := func(name string) string {
		source, err := sources.ReadFile("lua/" + name + ".lua")
		if err != nil {
			panic(err)
		}
		return string(source)
	}
	return agenda.Script(read("prelude"), read(name))
}

var (
	claimScript   = script("claim")
	publishScript = script("publish")
	cleanedScript = script("cleaned")
	retryScript   = script("retry")
	heldScript    = script("held")
	writeScript   = script("write")
	renewScript   = script("renew")
	finishScript  = script("finish")
	attachScript  = script("attach")
	retireScript  = script("retire")
	sealScript    = script("seal")
)

var errLost = errors.New("another worker took over")

// reply is what a script returned.
type reply struct {
	value any
	err   error
}

func (r reply) Err() error { return r.err }

func (r reply) Int() (int, error) {
	n, ok := r.value.(int64)
	if r.err == nil && !ok {
		return 0, errors.New("invalid reply of a script")
	}
	return int(n), r.err
}

func (r reply) StringSlice() ([]string, error) {
	values, ok := r.value.([]any)
	if r.err == nil && !ok {
		return nil, errors.New("invalid reply of a script")
	}
	out := make([]string, len(values))
	for i, value := range values {
		out[i], _ = value.(string)
	}
	return out, r.err
}

// run runs a script on the keys of a turn. When only the lists did not follow,
// Check repairs that.
func run(ctx context.Context, db *redis.Client, deployment string, script *redis.Script, turn string, args ...any) reply {
	value, err := follow(ctx, db, deployment, script, turn, args...)
	if errors.Is(err, agenda.ErrBehind) {
		err = nil
	}
	return reply{value, err}
}

// follow is like run, but fails with agenda.ErrBehind when only the lists did not
// follow.
func follow(ctx context.Context, db *redis.Client, deployment string, script *redis.Script, turn string, args ...any) (any, error) {
	names := append(state.TraceKeys(deployment, turn), state.HeadKey(deployment, turn))
	return state.Lists(db, deployment).Run(ctx, script, names, turn, args...)
}

func (s *Service) run(ctx context.Context, script *redis.Script, turn string, args ...any) reply {
	return run(ctx, s.db, s.deployment, script, turn, args...)
}

// short limits a request to Redis. It is still made when the work was given up.
func short(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), redisdb.Timeout)
}

// due returns the turns whose time has come on these lists, each with what the
// lists show.
func (s *Service) due(ctx context.Context, lists ...string) (map[string][]agenda.Seen, error) {
	found := map[string][]agenda.Seen{}
	for _, list := range lists {
		// Other workers read the same list, and take some of them.
		page, err := state.Lists(s.db, s.deployment).Due(ctx, list, 64)
		if err != nil {
			return nil, err
		}
		for _, one := range page {
			found[one.Member] = append(found[one.Member], agenda.Seen{
				List: list, Record: state.TraceKeys(s.deployment, one.Member)[0], Member: one.Member, At: one.At,
			})
		}
	}
	return found, nil
}

// ship uploads the next batch of a turn, or cleans up its recording.
func (s *Service) ship(ctx context.Context, turn string) error {
	token := rand.Text()
	raw, err := s.run(ctx, claimScript, turn, token, s.uploadLease.Milliseconds()).StringSlice()
	if err != nil || len(raw) == 0 {
		return err
	}
	// The lease ends a little later than the work.
	work, cancel := context.WithTimeout(ctx, s.uploadLease*9/10)
	defer cancel()
	started, kind := time.Now(), "upload"
	if raw[0] == "publish" {
		err = s.publish(work, turn, token, raw[1:])
	} else {
		kind = "clean"
		err = s.clean(work, turn, token, raw[0], raw[1])
	}
	s.tellWork(ctx, kind, started, err)
	if err != nil && !errors.Is(err, errLost) {
		s.retry(ctx, turn, token, kind, err)
	}
	return err
}

// tellWork reports work that ended. Another worker took over what was lost, a
// process that stops leaves the rest to others, and what waits for a part has not
// begun.
func (s *Service) tellWork(ctx context.Context, work string, started time.Time, err error) {
	if !errors.Is(err, errLost) && !errors.Is(err, errNotYet) && ctx.Err() == nil {
		s.worked(work, time.Since(started), err)
	}
}

func (s *Service) retry(ctx context.Context, turn, token, work string, cause error) {
	call, cancel := short(ctx)
	defer cancel()
	// Uploads and cleanups share their token and their queue.
	queue, told := work, "a trace is stored later"
	if work == "clean" {
		queue, told = "upload", "the recording of a trace is deleted later"
	}
	failures, _ := s.run(call, retryScript, turn, token, queue).Int()
	if ctx.Err() == nil && !errors.Is(cause, errNotYet) && (failures == 1 || failures%10 == 0) {
		s.log.Warn(told, observe.OperationID, turn, "work", work, "failures", failures, "error", cause)
	}
}

func (s *Service) publish(ctx context.Context, turn, token string, raw []string) error {
	u := update{about: &about{}, deployment: s.deployment, gap: raw[3] != ""}
	if err := json.Unmarshal([]byte(raw[0]), u.about); err != nil {
		return err
	}
	if raw[1] != "" {
		if err := json.Unmarshal([]byte(raw[1]), &u.previous); err != nil {
			return err
		}
	}
	u.epoch, _ = strconv.ParseUint(raw[2], 10, 64)
	if raw[4] != "" {
		if err := json.Unmarshal([]byte(raw[4]), &u.end); err != nil {
			return err
		}
	}
	attached, _ := strconv.Atoi(raw[8])
	for _, one := range raw[9 : 9+attached] {
		events, err := eventsOf([]byte(one))
		if err != nil {
			return err
		}
		u.events = append(u.events, events...)
	}
	if err := s.fetch(ctx, u.about, raw[9+attached:]); err != nil {
		return err
	}
	var broken []error
	u.steps, broken = readQueue(u.about, raw[9+attached:])
	for _, err := range broken {
		s.log.Error("a step of a trace cannot be read", observe.OperationID, turn, "error", err)
		u.gap = true
	}
	objects := s.recordings.leased(func(ctx context.Context) error {
		held, err := s.run(ctx, heldScript, turn, token).Int()
		if err == nil && held != 1 {
			err = errLost
		}
		return err
	})
	next, err := s.revise(ctx, objects, &u)
	if err != nil {
		return err
	}
	body, err := json.Marshal(next)
	if err != nil {
		return err
	}
	call, cancel := short(ctx)
	defer cancel()
	if ok, err := s.run(call, publishScript, turn, token, body, next.Revision, raw[3], raw[4], raw[5], raw[6], raw[7], raw[8]).Int(); err != nil {
		return err
	} else if ok != 1 {
		return errLost
	}
	if next.State == "incomplete" && u.end != nil {
		s.log.Warn("a trace is incomplete", observe.OperationID, turn, "reason", next.Missing, "steps", next.Received)
	}
	return nil
}

// revise writes the next revision and tells the readers.
func (s *Service) revise(ctx context.Context, objects *segments, u *update) (*publication, error) {
	if u.previous != nil && u.previous.Expected != nil && len(u.steps) == 0 {
		// Only results came after the end. Once the bucket was emptied, readers
		// use the finished snapshot, and that gets them anyway.
		if _, _, err := objects.Latest(ctx, u.about.Root); errors.Is(err, errMissing) {
			return u.previous, nil
		} else if err != nil {
			return nil, err
		}
	}
	next, err := publish(ctx, objects, u)
	if err != nil {
		return nil, err
	}
	return next, announce(ctx, objects, next)
}

func (s *Service) clean(ctx context.Context, turn, token, action, raw string) error {
	var a about
	if err := json.Unmarshal([]byte(raw), &a); err != nil {
		return err
	}
	if err := s.recordings.Delete(ctx, a.Root); err != nil {
		return err
	}
	call, cancel := short(ctx)
	defer cancel()
	place, _ := json.Marshal(place{a.Root, a.Path})
	if ok, err := s.run(call, cleanedScript, turn, token, action, place, s.recheck.Milliseconds()).Int(); err != nil {
		return err
	} else if ok != 1 {
		return errLost
	}
	return nil
}
