package service

import (
	"context"
	"io"
	"net/http"
	"time"

	"golang.org/x/sync/semaphore"
)

const (
	// light is what every request may bring at any time.
	light = 8 << 20
	// mostLarge is how many larger ones there are at once. One takes a few times
	// its size until it is stored.
	mostLarge = 2
	// arriving is how long the rest may take then.
	arriving = time.Minute
)

// fewLarge reads the rest of a large request only once there is a place for it.
func fewLarge(next http.Handler) http.Handler {
	places := semaphore.NewWeighted(mostLarge)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := &largeBody{ReadCloser: r.Body, ctx: r.Context(), places: places, conn: http.NewResponseController(w)}
		r.Body = body
		defer body.leave()
		next.ServeHTTP(w, r)
	})
}

type largeBody struct {
	io.ReadCloser
	ctx    context.Context
	places *semaphore.Weighted
	conn   *http.ResponseController
	read   int
	has    bool
}

func (b *largeBody) Read(p []byte) (int, error) {
	if b.read > light && !b.has {
		if err := b.places.Acquire(b.ctx, 1); err != nil {
			return 0, err
		}
		b.has = true
		// The wait was not the fault of the caller.
		_ = b.conn.SetReadDeadline(time.Now().Add(arriving))
	}
	n, err := b.ReadCloser.Read(p)
	b.read += n
	return n, err
}

func (b *largeBody) leave() {
	if b.has {
		b.places.Release(1)
	}
}
