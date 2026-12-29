package agentgateway

import (
	"bufio"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// Nobody holds a connection with a body that does not come, whether the request
// is refused, unknown or from one of our services.
func TestABodyHasToArriveInTime(t *testing.T) {
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(), AdminToken: rand.Text() + rand.Text()}
	s := replica(t, cfg)
	for name, c := range map[string]struct{ line, token string }{
		"a revocation":           {"POST /internal/v1/revoke", cfg.ServiceToken},
		"a refused revocation":   {"POST /internal/v1/revoke", "bad"},
		"a ticket to observe":    {"POST /internal/v1/admin/operations/op1/ticket", cfg.AdminToken},
		"a refused observer":     {"POST /internal/v1/admin/operations/op1/ticket", "bad"},
		"a method nobody serves": {"POST /healthz", ""},
		"a path nobody serves":   {"POST /nothing", ""},
		"a body nobody reads":    {"GET /healthz", ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			conn, err := net.Dial("tcp", strings.TrimPrefix(s.url, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			fmt.Fprintf(conn, "%s HTTP/1.1\r\nHost: gateway\r\nAuthorization: Bearer %s\r\nContent-Length: 500\r\n\r\n{", c.line, c.token)
			_ = conn.SetReadDeadline(time.Now().Add(12 * time.Second))
			from := bufio.NewReader(conn)
			res, err := http.ReadResponse(from, nil)
			var late net.Error
			if errors.As(err, &late) && late.Timeout() {
				t.Fatal("the connection is still held")
			}
			if err != nil {
				return
			}
			res.Body.Close()
			// It is of no use for a next request.
			if _, err = from.ReadByte(); errors.As(err, &late) && late.Timeout() {
				t.Fatal("the connection stays open")
			}
		})
	}
}

// Who is turned away does not get to stay until the body has arrived.
func TestARefusalDoesNotWaitForTheBody(t *testing.T) {
	s := newTestServer(t)
	s.gate.draining.Store(true)
	conn, err := net.Dial("tcp", strings.TrimPrefix(s.url, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprint(conn, "POST /api/exec/open HTTP/1.1\r\nHost: gateway\r\nContent-Length: 500\r\n\r\n{")
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	from := bufio.NewReader(conn)
	res, err := http.ReadResponse(from, nil)
	if err != nil || res.StatusCode != http.StatusServiceUnavailable || res.Header.Get("Retry-After") == "" {
		t.Fatal(res, err)
	}
	if _, err = io.Copy(io.Discard, res.Body); err != nil {
		t.Fatal(err)
	}
	var late net.Error
	if _, err = from.ReadByte(); errors.As(err, &late) && late.Timeout() {
		t.Fatal("the connection stays open")
	}
}
