package modelruntime

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"math/big"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// ReadOptions are the facts about a call its response needs.
type ReadOptions struct {
	// StartedAt is when the call began, for the measured latency.
	StartedAt time.Time
	// Provider is the channel's own name, for the diagnostics of an empty answer.
	Provider string
	// Model is what people selected, for the same diagnostics. Without it they
	// name the model of the request.
	Model string
	// Served is the channel that answered, when a gateway chose it.
	Served *Channel
	// Aliases are names that a gateway may put in an answer in place of the model
	// that gave it.
	Aliases []string
	// Price replaces the one of the route, when a gateway said what it charges.
	Price *Price
	// Attempt and MaxAttempts are reported with an empty answer.
	Attempt, MaxAttempts int
	// NewID makes the ids of tool calls the vendor did not name. Now is the clock.
	NewID func() string
	Now   func() time.Time
	// Heard is called for what arrives in a stream, also for an event that says
	// nothing and for a comment.
	Heard func()
	// Continue asks for the part of an answer that follows a token, with the
	// request that After makes, and closes the part before. It is nil when a
	// gateway asks, which passes all parts on as one answer.
	Continue func(token string) (*http.Response, error)
}

// Channel names a channel of a router.
type Channel struct{ RouterID, ID string }

func (o ReadOptions) now() time.Time {
	if o.Now != nil {
		return o.Now()
	}
	return time.Now()
}

func (o ReadOptions) newID() string {
	if o.NewID != nil {
		return o.NewID()
	}
	const letters = "1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
	id := make([]byte, 8)
	for i := range id {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(letters))))
		id[i] = letters[n.Int64()]
	}
	return string(id)
}

// response is an HTTP response while it is read.
type response struct {
	status int
	// statusText is the reason phrase of the status line.
	statusText string
	header     http.Header
	body       io.Reader
	source     *byteSource
}

func responseOf(answer *http.Response, heard func()) *response {
	_, reason, _ := strings.Cut(answer.Status, " ")
	return &response{status: answer.StatusCode, statusText: reason, header: answer.Header, body: answer.Body, source: &byteSource{body: answer.Body, heard: heard}}
}

// text reads everything that is left.
func (r *response) text() (string, *ModelError) {
	var all []byte
	for {
		chunk, err := r.source.next()
		if err != nil {
			return "", err
		}
		if chunk == nil {
			return decodeText(all), nil
		}
		all = append(all, chunk...)
	}
}

// stoppedError wraps an error the emit callback returned.
type stoppedError struct{ err error }

func (e *stoppedError) Error() string { return e.err.Error() }
func (e *stoppedError) Unwrap() error { return e.err }

// Read turns the response to a request into events, in order and as they
// arrive, and returns what they add up to. It reads until the upstream closes
// the stream, ctx ends or emit fails, and sets no time limit of its own.
//
// An error the model or the vendor caused is a *Failure. The completion is not
// nil once the response was accepted, and holds what arrived before a failure.
// The caller closes the body.
func (r *Request) Read(ctx context.Context, answer *http.Response, options ReadOptions, emit func(Event) error) (*Completion, error) {
	if r.reading == nil {
		return nil, errors.New("the request was not built by Convert")
	}
	if options.StartedAt.IsZero() {
		options.StartedAt = options.now()
	}
	body := responseOf(answer, options.Heard)
	if ctx.Done() != nil {
		// Reading blocks until the body is closed.
		stop := context.AfterFunc(ctx, func() { _ = answer.Body.Close() })
		defer stop()
	}
	about := *r.reading
	if served := options.Served; served != nil {
		for _, scope := range []*stateScope{&about.reasoningScope, &about.thoughtScope} {
			// A zero scope stays without a channel: that request stores no state.
			if *scope != (stateScope{}) {
				scope.router, scope.channel = served.RouterID, served.ID
			}
		}
	}
	if options.Price != nil && about.price != nil {
		about.price = options.Price
	}
	completion := &Completion{ReportedCost: js.Undefined}
	stream := &modelStream{
		reading: &about, body: body, options: options, completed: completion, index: -1, measured: !r.reading.untimed, enableStreaming: true,
		emit: func(event Event) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := emit(event); err != nil {
				return &stoppedError{err}
			}
			return nil
		},
	}
	accepted := false
	thrown := try(func() {
		r.reading.open(stream, func() { accepted = true })
		stream.finish()
		if stream.stop == nil {
			completion.close(r.reading)
		}
	})
	if err := ctx.Err(); err != nil {
		return completion, err
	}
	var stopped *stoppedError
	switch {
	case errors.As(stream.stop, &stopped):
		return completion, stopped.err
	case stream.stop != nil:
		return completion, stream.stop
	case thrown != nil && !accepted:
		return nil, r.reading.refused(thrown)
	case thrown != nil:
		return completion, &Failure{Name: thrown.Name, Message: thrown.Message, Detail: thrown.object(), Cause: thrown.behind()}
	}
	if failure := completion.settle(r.reading, options); failure != nil {
		return completion, failure
	}
	return completion, nil
}

// Streams reports whether the request asks for a stream, not for one document.
func (r *Request) Streams() bool { return r.reading == nil || r.reading.streaming }

// ConnectionFailure is how LobeHub reports a request that got no response.
func (r *Request) ConnectionFailure(err error) *Failure {
	if r.reading == nil {
		return &Failure{Name: "Error", Message: err.Error()}
	}
	return r.reading.refused(r.reading.unreachable(err))
}

func (r *reading) refused(thrown *ModelError) (failure *Failure) {
	if second := try(func() { failure = r.refuse(thrown) }); second != nil {
		failure = &Failure{Name: second.Name, Message: second.Message, Detail: js.Obj()}
	}
	failure.Status = thrown.status
	failure.ImagesRefused = r.imageLinks && imagesRefused(thrown.Message)
	return failure
}

// imagesRefused says whether a file behind an address could not be downloaded.
func imagesRefused(message string) bool {
	return slices.Contains([]string{"RemoteMediaDownloadFailed", "RemoteMediaDownloadTimeout"}, classify(message))
}
