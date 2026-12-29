package tracing

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// ErrInvalid is returned for a result that will not be accepted later either.
var ErrInvalid = errors.New("invalid result")

// Attach adds events to the last step of a turn. The host works them out after
// the turn has ended. The same event may come again.
func (s *Service) Attach(ctx context.Context, turn, event, result string) error {
	value, err := js.Parse(result)
	events, ok := js.AsArray(value)
	if err != nil || !ok {
		return fmt.Errorf("%w: not a list of events", ErrInvalid)
	}
	for _, one := range events {
		if js.AsObject(one) == nil {
			return fmt.Errorf("%w: an event is not an object", ErrInvalid)
		}
	}
	if !harmless(value, 0) {
		return fmt.Errorf("%w: it holds a secret", ErrInvalid)
	}
	state, err := s.attach(ctx, turn, event, js.Stringify(value), nil)
	if err == nil && state == 2 {
		// The trace was finished and cleaned up. Only the database knows it now.
		var path string
		if path, err = s.finished(ctx, turn); err != nil {
			return err
		}
		state = 0
		if validPath(path) && strings.HasSuffix(path, "/"+turn+".json.zst") {
			about, _ := json.Marshal(place{Path: path})
			state, err = s.attach(ctx, turn, event, js.Stringify(value), about)
		}
	}
	switch {
	case err != nil:
		return err
	case state < 0:
		return fmt.Errorf("%w: the event was attached before with another one", ErrInvalid)
	case state == 0:
		s.log.Info("a result has no trace to go to", observe.OperationID, turn)
	}
	return nil
}

// attach also fails when only the lists did not follow. A trace that was cleaned
// up is on none of them, so the watchdog would not find the result. The host
// sends it again then.
func (s *Service) attach(ctx context.Context, turn, event string, result, about []byte) (int, error) {
	value, err := follow(ctx, s.db, s.deployment, attachScript, turn, event, result, about)
	if err != nil {
		return 0, err
	}
	return reply{value, nil}.Int()
}

// Purge follows the deletion of the source of a turn. The finished trace is
// still written, as it always was, and then the recording goes.
func (s *Service) Purge(ctx context.Context, turn string) error {
	return s.run(ctx, retireScript, turn).Err()
}

const stageTime = 2 * time.Minute

var releaseScript = redis.NewScript(`if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0`)

// Prepare writes one file with what a turn recorded so far, because someone
// wants to download it. It does not wait: the host finds the file in
// latest.json.
func (s *Service) Prepare(turn string) {
	s.begin(func() {
		ctx, cancel := context.WithTimeout(s.life, stageTime)
		defer cancel()
		select {
		case s.staging <- struct{}{}:
			defer func() { <-s.staging }()
		case <-s.stop:
			return
		case <-ctx.Done():
			return
		}
		if err := s.stage(ctx, turn); err != nil && s.life.Err() == nil {
			s.log.Warn("a turn that goes on could not be prepared for a download", observe.OperationID, turn, "error", err)
		}
	})
}

func (s *Service) stage(ctx context.Context, turn string) error {
	key := state.TraceKeys(s.deployment, turn)[0]
	fields, err := s.db.HMGet(ctx, key, "about", "published", "end", "retired").Result()
	if err != nil {
		return err
	}
	src := source{about: &about{}}
	about, _ := fields[0].(string)
	published, _ := fields[1].(string)
	if about == "" || published == "" || fields[2] != nil || fields[3] != nil {
		return nil
	}
	if json.Unmarshal([]byte(about), src.about) != nil || json.Unmarshal([]byte(published), &src.newest) != nil {
		return errCorrupt
	}
	if src.newest.Received == 0 {
		return nil
	}
	lock, token := key+":stage", rand.Text()
	if won, err := s.db.SetNX(ctx, lock, token, stageTime).Result(); err != nil || !won {
		return err
	}
	defer func() {
		call, cancel := short(ctx)
		defer cancel()
		_ = releaseScript.Run(call, s.db, []string{lock}, token).Err()
	}()
	revision, done := src.newest.Revision, false
	there := func(doc *latest) bool {
		return doc.Revision == 0 || doc.Stage != nil && doc.Stage.Revision >= revision
	}
	if err = updateLatest(ctx, s.recordings, src.about.Root, func(doc *latest) bool { done = there(doc); return false }); err != nil || done {
		return err
	}
	file := written{Key: stageKey(src.about.Root, revision), Revision: revision}
	out, err := s.recordings.Stage(ctx, file.Key)
	if err != nil {
		return err
	}
	defer out.Abort()
	if _, err = writeSnapshot(ctx, s.recordings, &src, out); err != nil {
		return err
	}
	if err = out.Commit(); err != nil {
		return err
	}
	return updateLatest(ctx, s.recordings, src.about.Root, func(doc *latest) bool {
		if there(doc) {
			return false
		}
		doc.Stage = &file
		return true
	})
}
