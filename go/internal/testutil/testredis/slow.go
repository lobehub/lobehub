package testredis

import (
	"io"
	"net"
	"net/url"
	"sync/atomic"
	"testing"
	"time"
)

// Slow is a Redis behind a line that carries only so many bytes a second for
// each connection and direction.
type Slow struct {
	URL string
	// Rate can change while connections are open. 0 is without a limit.
	Rate atomic.Int64
}

// NewSlow puts such a line in front of a Redis without TLS.
func NewSlow(t testing.TB, endpoint string, rate int64) *Slow {
	t.Helper()
	u, err := url.Parse(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	behind := u.Host
	front, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { front.Close() })
	u.Host = front.Addr().String()
	s := &Slow{URL: u.String()}
	s.Rate.Store(rate)
	go func() {
		for {
			near, err := front.Accept()
			if err != nil {
				return
			}
			far, err := net.Dial("tcp", behind)
			if err != nil {
				near.Close()
				continue
			}
			go s.carry(near, far)
			go s.carry(far, near)
		}
	}()
	return s
}

func (s *Slow) carry(to, from net.Conn) {
	defer to.Close()
	defer from.Close()
	piece := make([]byte, 32<<10)
	for {
		n, err := from.Read(piece)
		if n > 0 {
			if rate := s.Rate.Load(); rate > 0 {
				time.Sleep(time.Duration(n) * time.Second / time.Duration(rate))
			}
			if _, bad := to.Write(piece[:n]); bad != nil {
				return
			}
		}
		if err != nil {
			if err != io.EOF {
				return
			}
			return
		}
	}
}
