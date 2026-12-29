package mtlstest

import (
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"testing"
	"time"
)

// Serve answers behind the listener that wrap makes, such as
// mtls.Certificate.Listener. It returns the address by the name in the
// certificates.
func Serve(t testing.TB, wrap func(net.Listener) net.Listener, handler http.Handler) string {
	t.Helper()
	plain, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: handler}
	go func() { _ = server.Serve(wrap(plain)) }()
	t.Cleanup(func() { _ = server.Close() })
	return fmt.Sprintf("https://localhost:%d", plain.Addr().(*net.TCPAddr).Port)
}

// Shown is what the certificate of a server at a host:port has as its serial
// number.
func Shown(t testing.TB, address string) string {
	t.Helper()
	conn, err := tls.Dial("tcp", address, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	return conn.ConnectionState().PeerCertificates[0].SerialNumber.String()
}

// Renewed waits until the server at a host:port shows another certificate than
// before.
func Renewed(t testing.TB, address, before string) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); Shown(t, address) == before; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the certificate is still the old one")
		}
	}
}

// Hold sends a request whose body does not end until finish is called, which
// returns the status of the answer, or 0 without one.
func Hold(t testing.TB, client *http.Client, address string) (finish func() int) {
	t.Helper()
	body, rest := io.Pipe()
	r, err := http.NewRequest(http.MethodPost, address, body)
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	status := make(chan int, 1)
	go func() {
		reply, err := client.Do(r)
		if err != nil {
			status <- 0
			return
		}
		_ = reply.Body.Close()
		status <- reply.StatusCode
	}()
	// Returns once the client reads it, which is when it is connected.
	_, _ = io.WriteString(rest, "{")
	time.Sleep(200 * time.Millisecond)
	return func() int {
		_, _ = io.WriteString(rest, "}")
		_ = rest.Close()
		return <-status
	}
}
