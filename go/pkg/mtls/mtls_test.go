package mtls

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/lobehub/lobehub/go/pkg/mtls/mtlstest"
)

func open(t *testing.T, leaf mtlstest.Leaf, roots ...*mtlstest.CA) *Certificate {
	t.Helper()
	dir := t.TempDir()
	mtlstest.Write(t, dir, leaf, roots...)
	c, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func (c *Certificate) mustReload(t *testing.T, leaf mtlstest.Leaf, roots ...*mtlstest.CA) {
	t.Helper()
	mtlstest.Write(t, c.dir, leaf, roots...)
	if changed, err := c.Reload(); err != nil || !changed {
		t.Fatalf("changed %v, %v", changed, err)
	}
}

// serve returns the address by the name in the certificate.
func serve(t *testing.T, c *Certificate, handler http.HandlerFunc) string {
	t.Helper()
	plain, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &http.Server{Handler: handler}
	go func() { _ = s.Serve(c.Listener(plain)) }()
	t.Cleanup(func() { _ = s.Close() })
	return fmt.Sprintf("https://localhost:%d", plain.Addr().(*net.TCPAddr).Port)
}

func get(client *http.Client, address string) (string, error) {
	r, err := client.Get(address)
	if err != nil {
		return "", err
	}
	defer func() { _ = r.Body.Close() }()
	body, err := io.ReadAll(r.Body)
	return string(body), err
}

func whoCalls(c *Certificate) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { _, _ = fmt.Fprintf(w, "caller %q", c.Caller(r)) }
}

func TestOnlyServicesOfTheSameEnvironmentAreCallers(t *testing.T) {
	ca, other := mtlstest.NewCA(t), mtlstest.NewCA(t)
	server := open(t, ca.Production(t, "oidc"), ca)
	address := serve(t, server, whoCalls(server))
	later := time.Now().Add(time.Hour)

	for name, test := range map[string]struct {
		leaf   mtlstest.Leaf
		caller string
	}{
		"production":        {ca.Production(t, "lobehub"), "lobehub"},
		"staging":           {ca.Issue(t, later, "spiffe://staging.lobehub.internal/lobehub"), ""},
		"two URIs":          {ca.Issue(t, later, "spiffe://production.lobehub.internal/lobehub", "spiffe://production.lobehub.internal/oidc"), ""},
		"no URI":            {ca.Issue(t, later), ""},
		"another domain":    {ca.Issue(t, later, "spiffe://production.lobehub.internal.example.com/lobehub"), ""},
		"another scheme":    {ca.Issue(t, later, "https://production.lobehub.internal/lobehub"), ""},
		"a longer path":     {ca.Issue(t, later, "spiffe://production.lobehub.internal/lobehub/x"), ""},
		"a query":           {ca.Issue(t, later, "spiffe://production.lobehub.internal/lobehub?x"), ""},
		"an escaped name":   {ca.Issue(t, later, "spiffe://production.lobehub.internal/%6Cobehub"), ""},
		"a port":            {ca.Issue(t, later, "spiffe://production.lobehub.internal:1/lobehub"), ""},
		"without a service": {ca.Issue(t, later, "spiffe://production.lobehub.internal/"), ""},
	} {
		client := &http.Client{Transport: certificateOnly(t, test.leaf, ca)}
		if got, err := get(client, address); err != nil || got != fmt.Sprintf("caller %q", test.caller) {
			t.Errorf("%s: got %s, %v", name, got, err)
		}
	}

	for name, leaf := range map[string]mtlstest.Leaf{
		"nothing":      {},
		"another root": other.Production(t, "lobehub"),
		"expired":      ca.Issue(t, time.Now().Add(-time.Minute), "spiffe://production.lobehub.internal/lobehub"),
	} {
		client := &http.Client{Transport: certificateOnly(t, leaf, ca)}
		if got, err := get(client, address); err == nil {
			t.Errorf("%s: got %s", name, got)
		}
	}
	if got, _ := get(http.DefaultClient, "http"+strings.TrimPrefix(address, "https")); strings.Contains(got, "caller") {
		t.Errorf("without TLS: got %s", got)
	}
}

// certificateOnly shows certificates that Open refuses to read.
func certificateOnly(t *testing.T, leaf mtlstest.Leaf, root *mtlstest.CA) *http.Transport {
	t.Helper()
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(root.PEM)
	config := &tls.Config{RootCAs: pool}
	if leaf.Cert != nil {
		own, err := tls.X509KeyPair(leaf.Cert, leaf.Key)
		if err != nil {
			t.Fatal(err)
		}
		// Also when the server says that it would not take it.
		config.GetClientCertificate = func(*tls.CertificateRequestInfo) (*tls.Certificate, error) { return &own, nil }
	}
	transport := &http.Transport{TLSClientConfig: config}
	t.Cleanup(transport.CloseIdleConnections)
	return transport
}

func TestAClientChecksWhomItReached(t *testing.T) {
	ca, other := mtlstest.NewCA(t), mtlstest.NewCA(t)
	server := open(t, ca.Production(t, "oidc"), ca, other)
	address := serve(t, server, whoCalls(server))
	mine := open(t, ca.Production(t, "lobehub"), ca)
	client := &http.Client{Transport: mine.Transport()}
	byIP := strings.Replace(address, "localhost", "127.0.0.1", 1)

	for _, when := range []string{"at the start", "with a new certificate"} {
		if got, err := get(client, address); err != nil || got != `caller "lobehub"` {
			t.Errorf("%s: got %s, %v", when, got, err)
		}
		if got, err := get(client, byIP); err == nil || !strings.Contains(err.Error(), "127.0.0.1") {
			t.Errorf("%s, at an address that is not in the certificate: got %s, %v", when, got, err)
		}
		mine.mustReload(t, ca.Production(t, "lobehub"), ca)
	}

	stranger := open(t, other.Production(t, "lobehub"), other)
	if got, err := get(&http.Client{Transport: stranger.Transport()}, address); err == nil {
		t.Errorf("a server of another root: got %s", got)
	}
}

func TestNewCertificatesAndRootsDoNotInterruptAStream(t *testing.T) {
	first, second := mtlstest.NewCA(t), mtlstest.NewCA(t)
	server := open(t, first.Production(t, "oidc"), first)
	next := make(chan string)
	address := serve(t, server, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/stream" {
			whoCalls(server)(w, r)
			return
		}
		for line := range next {
			_, _ = fmt.Fprintln(w, line)
			w.(http.Flusher).Flush()
		}
	})
	mine := open(t, first.Production(t, "lobehub"), first)
	client := &http.Client{Transport: mine.Transport()}

	stream := make(chan *http.Response, 1)
	go func() {
		r, err := client.Get(address + "/stream")
		if err != nil {
			t.Error(err)
		}
		stream <- r
	}()
	next <- "begin"
	response := <-stream
	if response == nil {
		t.FailNow()
	}
	defer func() { _ = response.Body.Close() }()
	lines := bufio.NewScanner(response.Body)
	expect := func(want string) {
		t.Helper()
		if !lines.Scan() || lines.Text() != want {
			t.Fatalf("got %q, %v, want %q", lines.Text(), lines.Err(), want)
		}
	}
	expect("begin")

	works := func(when string) {
		t.Helper()
		if got, err := get(client, address); err != nil || got != `caller "lobehub"` {
			t.Errorf("%s: got %s, %v", when, got, err)
		}
		next <- when
		expect(when)
	}
	// The order in which a deployment replaces its root. One side is always first.
	server.mustReload(t, first.Production(t, "oidc"), first, second)
	works("the server trusts both")
	mine.mustReload(t, first.Production(t, "lobehub"), first, second)
	works("both trust both")
	server.mustReload(t, second.Production(t, "oidc"), first, second)
	works("the server has a certificate of the new root")
	mine.mustReload(t, second.Production(t, "lobehub"), first, second)
	works("both have a certificate of the new root")
	server.mustReload(t, second.Production(t, "oidc"), second)
	mine.mustReload(t, second.Production(t, "lobehub"), second)
	works("the old root is gone")
	if got, err := get(&http.Client{Transport: certificateOnly(t, first.Production(t, "lobehub"), second)}, address); err == nil {
		t.Errorf("a certificate of the old root: got %s", got)
	}

	close(next)
	if lines.Scan() || lines.Err() != nil {
		t.Errorf("the stream ended with %q, %v", lines.Text(), lines.Err())
	}
}

// With a ticket, a caller would come back in after its root is gone.
func TestEveryConnectionShowsItsCertificate(t *testing.T) {
	ca := mtlstest.NewCA(t)
	server := open(t, ca.Production(t, "oidc"), ca)
	address := serve(t, server, func(w http.ResponseWriter, r *http.Request) {
		_, _ = fmt.Fprint(w, r.TLS.DidResume)
	})
	transport := certificateOnly(t, ca.Production(t, "lobehub"), ca)
	transport.TLSClientConfig.ClientSessionCache = tls.NewLRUClientSessionCache(10)
	transport.DisableKeepAlives = true
	for range 2 {
		if got, err := get(&http.Client{Transport: transport}, address); err != nil || got != "false" {
			t.Errorf("resumed: %s, %v", got, err)
		}
	}
}

// damaged is the PEM without a few of its characters.
func damaged(pem []byte) []byte {
	start := bytes.IndexByte(pem, '\n') + 1
	return slices.Concat(pem[:start], pem[start+21:])
}

func TestFilesThatCannotBeUsedStopTheStart(t *testing.T) {
	ca := mtlstest.NewCA(t)
	good, other := ca.Production(t, "oidc"), ca.Production(t, "oidc")
	for name, write := range map[string]func(dir string){
		"nothing":     func(string) {},
		"another key": func(dir string) { mtlstest.Write(t, dir, mtlstest.Leaf{Cert: good.Cert, Key: other.Key}, ca) },
		"no root":     func(dir string) { mtlstest.Write(t, dir, good) },
		"half a root": func(dir string) { mtlstest.Write(t, dir, good, ca, &mtlstest.CA{PEM: ca.PEM[:len(ca.PEM)/2]}) },
		"a damaged root before a good one": func(dir string) {
			mtlstest.Write(t, dir, good, &mtlstest.CA{PEM: damaged(ca.PEM)}, ca)
		},
		"a damaged certificate behind its own": func(dir string) {
			mtlstest.Write(t, dir, mtlstest.Leaf{Cert: slices.Concat(good.Cert, damaged(ca.PEM)), Key: good.Key}, ca)
		},
		"no identity": func(dir string) { mtlstest.Write(t, dir, ca.Issue(t, time.Now().Add(time.Hour)), ca) },
		"expired": func(dir string) {
			mtlstest.Write(t, dir, ca.Issue(t, time.Now().Add(-time.Minute), "spiffe://production.lobehub.internal/oidc"), ca)
		},
		"not valid yet": func(dir string) {
			leaf := ca.IssueFrom(t, time.Now().Add(time.Hour), time.Now().Add(2*time.Hour), "spiffe://production.lobehub.internal/oidc")
			mtlstest.Write(t, dir, leaf, ca)
		},
		"no key at all": func(dir string) { mtlstest.Write(t, dir, good, ca); _ = os.Remove(filepath.Join(dir, "tls.key")) },
	} {
		dir := t.TempDir()
		write(dir)
		if _, err := Open(dir); err == nil || !strings.Contains(err.Error(), DirVariable) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestWatchKeepsWhatWorks(t *testing.T) {
	ca := mtlstest.NewCA(t)
	server := open(t, ca.Production(t, "oidc"), ca)
	registry := prometheus.NewRegistry()
	server.Register(registry)
	client := &http.Client{Transport: open(t, ca.Production(t, "lobehub"), ca).Transport()}
	address := serve(t, server, whoCalls(server))
	ctx, stop := context.WithCancel(t.Context())
	stopped := make(chan struct{})
	go func() { server.watch(ctx, time.Millisecond); close(stopped) }()
	defer func() { stop(); <-stopped }()
	eventually := func(what string, done func() bool) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); !done(); time.Sleep(time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("%s: nothing happened", what)
			}
		}
	}

	if err := os.WriteFile(filepath.Join(server.dir, "tls.crt"), []byte("damaged"), 0o600); err != nil {
		t.Fatal(err)
	}
	eventually("failure", func() bool { return server.failures.Load() > 0 })
	if got, err := get(client, address); err != nil || got != `caller "lobehub"` {
		t.Errorf("with damaged files: got %s, %v", got, err)
	}

	notAfter := time.Now().Add(3 * time.Hour).Truncate(time.Second)
	mtlstest.Write(t, server.dir, ca.Issue(t, notAfter, "spiffe://production.lobehub.internal/oidc"), ca)
	eventually("new certificate", func() bool { return server.current.Load().notAfter.Equal(notAfter) })
	stop()
	<-stopped
	families, err := registry.Gather()
	if err != nil || len(families) != 2 {
		t.Fatalf("got %v, %v", families, err)
	}
	if got := families[0]; got.GetName() != "lobehub_internal_tls_not_after_seconds" || got.GetMetric()[0].GetGauge().GetValue() != float64(notAfter.Unix()) {
		t.Errorf("got %v", got)
	}
	if got := families[1]; got.GetName() != "lobehub_internal_tls_reload_failures_total" || got.GetMetric()[0].GetCounter().GetValue() < 1 {
		t.Errorf("got %v", got)
	}
}

func TestAddr(t *testing.T) {
	for value, want := range map[string]string{"": ":8443", " 9443 ": ":9443", "0": "", "65536": "", "yes": "", ":8443": ""} {
		got, err := Addr(func(string) string { return value })
		if got != want || (err == nil) != (want != "") {
			t.Errorf("%q: got %q, %v", value, got, err)
		}
	}
}

// The proxy of a deployment is for model providers.
func TestAServiceIsReachedWithoutAProxy(t *testing.T) {
	ca := mtlstest.NewCA(t)
	c := open(t, ca.Production(t, "lobehub"), ca)
	address := mtlstest.Serve(t, c.Listener, http.NotFoundHandler())
	settings := &http.Transport{Proxy: func(*http.Request) (*url.URL, error) { return nil, errors.New("the proxy was asked") }}
	reply, err := (&http.Client{Transport: c.TransportLike(settings)}).Get(address)
	if err != nil {
		t.Fatal(err)
	}
	reply.Body.Close()
	if c.Transport().(*transport).now().Proxy != nil {
		t.Error("a client with the usual settings goes through the proxy")
	}
}

// A client keeps its own limits, whichever certificate it shows.
func TestATransportHasTheSettingsOfAnother(t *testing.T) {
	ca := mtlstest.NewCA(t)
	c := open(t, ca.Production(t, "lobehub"), ca)
	settings := &http.Transport{IdleConnTimeout: 4 * time.Second, MaxIdleConnsPerHost: 64}
	made := c.TransportLike(settings).(*transport)
	for range 2 {
		if got := made.now(); got == settings || got.IdleConnTimeout != 4*time.Second || got.MaxIdleConnsPerHost != 64 || got.TLSClientConfig == nil {
			t.Errorf("got %+v", got)
		}
		c.mustReload(t, ca.Production(t, "lobehub"), ca)
	}
}

func TestWhoIsShownTheCertificate(t *testing.T) {
	ca := mtlstest.NewCA(t)
	c := open(t, ca.Production(t, "lobehub"), ca)
	for address, want := range map[string]bool{"https://a": true, "HTTPS://a": true, "http://a": false, "https:/a": false, "": false, "https://": false} {
		if got := c.ShownTo(address); got != want {
			t.Errorf("%s: %v", address, got)
		}
	}
	if (*Certificate)(nil).ShownTo("https://a") {
		t.Error("there is no certificate to show")
	}
}
