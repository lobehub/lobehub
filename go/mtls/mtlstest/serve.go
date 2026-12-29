package mtlstest

import (
	"crypto/tls"
	"fmt"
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
