package devicegateway

import (
	"io"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

// maxWaiting is how many connections may be open for something that is still to
// come from a device or a browser: its ticket, or the body of its request.
const maxWaiting = 1024

// An entry bounds the connections that wait. Nothing is read before enter.
type entry struct{ waiting atomic.Int64 }

// enter takes a place, or answers that there is none. The place is free again
// after the first call of leave.
func (e *entry) enter(w http.ResponseWriter, r *http.Request) (leave func(), ok bool) {
	leave = sync.OnceFunc(func() { e.waiting.Add(-1) })
	if e.waiting.Add(1) <= maxWaiting {
		return leave, true
	}
	leave()
	Refuse(w, r)
	return nil, false
}

// Refuse answers that there is no room. An answer usually waits until the body
// of its request is here, and so would hold what there is no room for.
func Refuse(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength != 0 {
		w.Header().Set("Connection", "close")
		_ = http.NewResponseController(w).SetReadDeadline(time.Now())
	}
	w.Header().Set("Retry-After", "1")
	http.Error(w, "gateway unavailable", http.StatusServiceUnavailable)
}

// arriving is a body that leaves the entry with its last byte. The answer may
// take much longer.
type arriving struct {
	io.ReadCloser
	leave func()
}

func (b arriving) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err == io.EOF {
		b.leave()
	}
	return n, err
}
