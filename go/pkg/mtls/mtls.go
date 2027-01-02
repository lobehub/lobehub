// Package mtls is how LobeHub's services prove to each other who they are:
// each has a certificate that names it, shows it when it calls and when it is
// called, and takes a renewed one without a restart. packages/proto/src/tls.ts
// is the same for services in Node.
package mtls

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

const (
	// DirVariable names the folder with tls.crt, tls.key and ca.crt. Without it a
	// service has no certificate, and uses tokens only.
	DirVariable = "INTERNAL_TLS_DIR"
	// PortVariable changes the port, for several services on one computer.
	PortVariable = "INTERNAL_TLS_PORT"

	defaultPort = "8443"
)

// CheckEvery is how often Watch looks for new files. Only tests change it.
var CheckEvery = time.Minute

// Addr is where a service with a certificate listens for the others.
func Addr(getenv func(string) string) (string, error) {
	port := strings.TrimSpace(getenv(PortVariable))
	if port == "" {
		port = defaultPort
	}
	if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
		return "", fmt.Errorf("%s is not a port", PortVariable)
	}
	return ":" + port, nil
}

// FromEnv opens the certificate of this process and the port for callers that
// show theirs. Without DirVariable both are nil. The caller closes the port, and
// runs Watch for as long as the process lives.
func FromEnv(getenv func(string) string) (*Certificate, net.Listener, error) {
	dir := strings.TrimSpace(getenv(DirVariable))
	if dir == "" {
		return nil, nil, nil
	}
	addr, err := Addr(getenv)
	if err != nil {
		return nil, nil, err
	}
	c, err := Open(dir)
	if err != nil {
		return nil, nil, err
	}
	plain, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, nil, fmt.Errorf("the port for callers with a certificate, which %s can change: %w", PortVariable, err)
	}
	return c, c.Listener(plain), nil
}

// Certificate is the one that this process uses now, with the roots it trusts.
type Certificate struct {
	dir      string
	current  atomic.Pointer[material]
	failures atomic.Uint64
}

// files are tls.crt, tls.key and ca.crt.
type files [3][]byte

type material struct {
	files    files
	identity Identity
	notAfter time.Time
	own      tls.Certificate
	roots    *x509.CertPool
	server   *tls.Config
}

// Open reads the certificate, and fails when it cannot be used. Watch keeps it
// current.
func Open(dir string) (*Certificate, error) {
	c := &Certificate{dir: dir}
	if _, err := c.Reload(); err != nil {
		return nil, fmt.Errorf("%s: %w", DirVariable, err)
	}
	return c, nil
}

// Watch takes new files until ctx ends. When they cannot be used, the process
// goes on with what it has.
func (c *Certificate) Watch(ctx context.Context) { c.watch(ctx, CheckEvery) }

func (c *Certificate) watch(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		changed, err := c.Reload()
		switch now := c.current.Load(); {
		case err != nil:
			c.failures.Add(1)
			slog.ErrorContext(ctx, "cannot read the internal certificate, the one in memory stays in use", "error", err, "not_after", now.notAfter)
		case changed:
			slog.InfoContext(ctx, "took a new internal certificate", "service", now.identity.Service, "not_after", now.notAfter)
		}
	}
}

// Reload takes new files now. Without new ones it returns false.
func (c *Certificate) Reload() (changed bool, err error) {
	read, err := readFiles(c.dir)
	if err != nil {
		return false, err
	}
	if now := c.current.Load(); now != nil && now.files.equal(read) {
		return false, nil
	}
	next, err := parse(read)
	if err != nil {
		return false, err
	}
	c.current.Store(next)
	return true, nil
}

func (f files) equal(other files) bool {
	for i := range f {
		if !bytes.Equal(f[i], other[i]) {
			return false
		}
	}
	return true
}

// readFiles reads until it has seen the same twice: Kubernetes replaces all
// files at once, possibly between two of them.
func readFiles(dir string) (files, error) {
	var last files
	for attempt := range 5 {
		var now files
		for i, name := range []string{"tls.crt", "tls.key", "ca.crt"} {
			var err error
			if now[i], err = os.ReadFile(filepath.Join(dir, name)); err != nil {
				return files{}, err
			}
		}
		if attempt > 0 && now.equal(last) {
			return now, nil
		}
		last = now
	}
	return files{}, errors.New("the files keep changing")
}

func parse(read files) (*material, error) {
	own, err := tls.X509KeyPair(read[0], read[1])
	if err != nil {
		return nil, fmt.Errorf("tls.crt and tls.key: %w", err)
	}
	if _, err := parseCertificates(read[0]); err != nil {
		return nil, fmt.Errorf("tls.crt: %w", err)
	}
	identity, err := identityOf(own.Leaf)
	if err != nil {
		return nil, fmt.Errorf("tls.crt: %w", err)
	}
	if time.Now().After(own.Leaf.NotAfter) {
		return nil, fmt.Errorf("tls.crt: the certificate has expired at %s", own.Leaf.NotAfter.Format(time.RFC3339))
	}
	if time.Now().Before(own.Leaf.NotBefore) {
		return nil, fmt.Errorf("tls.crt: the certificate is not valid before %s", own.Leaf.NotBefore.Format(time.RFC3339))
	}
	trusted, err := parseCertificates(read[2])
	if err != nil {
		return nil, fmt.Errorf("ca.crt: %w", err)
	}
	roots := x509.NewCertPool()
	for _, it := range trusted {
		roots.AddCert(it)
	}
	return &material{
		files: read, identity: identity, notAfter: own.Leaf.NotAfter, own: own, roots: roots,
		server: &tls.Config{
			Certificates: []tls.Certificate{own},
			ClientAuth:   tls.RequireAndVerifyClientCert,
			ClientCAs:    roots,
			MinVersion:   tls.VersionTLS13,
			NextProtos:   []string{"http/1.1"},
			// A ticket lets a caller back in without a look at its certificate.
			SessionTicketsDisabled: true,
		},
	}, nil
}

// parseCertificates does not skip a damaged one, as crypto/tls and crypto/x509
// do.
func parseCertificates(rest []byte) ([]*x509.Certificate, error) {
	expected := bytes.Count(rest, []byte("-----BEGIN"))
	var found []*x509.Certificate
	for {
		var block *pem.Block
		if block, rest = pem.Decode(rest); block == nil {
			break
		}
		certificate, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return nil, err
		}
		found = append(found, certificate)
	}
	if len(found) == 0 || len(found) != expected {
		return nil, errors.New("it is empty or damaged")
	}
	return found, nil
}

// Identity is the one that this process shows to others.
func (c *Certificate) Identity() Identity { return c.current.Load().identity }

// Listener lets only callers in that show a certificate of a trusted root. Who
// they are, Caller says.
func (c *Certificate) Listener(plain net.Listener) net.Listener {
	return tls.NewListener(plain, &tls.Config{
		MinVersion: tls.VersionTLS13,
		GetConfigForClient: func(*tls.ClientHelloInfo) (*tls.Config, error) {
			return c.current.Load().server, nil
		},
	})
}

// Caller names the service that sent a request, or returns "" when it is not
// one of this environment.
func (c *Certificate) Caller(r *http.Request) string {
	if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 {
		return ""
	}
	caller, err := identityOf(r.TLS.PeerCertificates[0])
	if err != nil || caller.Environment != c.Identity().Environment {
		return ""
	}
	return caller.Service
}

// ShownTo reports whether a service at this address gets the certificate. It
// gets a token otherwise, also when it refuses the certificate. Without a
// certificate every service gets one.
func (c *Certificate) ShownTo(address string) bool {
	return c != nil && len(address) > 8 && strings.EqualFold(address[:8], "https://")
}

// Transport is for a client of the other services. It has connections of its
// own.
func (c *Certificate) Transport() http.RoundTripper {
	return c.TransportLike(shutdown.Transport())
}

// TransportLike has the timeouts and limits of another transport, which is only
// copied, and goes through no proxy.
func (c *Certificate) TransportLike(settings *http.Transport) http.RoundTripper {
	return &transport{certificate: c, settings: settings}
}

// transport makes a new http.Transport for a new certificate. A callback that
// checks the server with the current roots would have to repeat what
// crypto/tls does, and misses the name when the address is an IP.
type transport struct {
	certificate *Certificate
	settings    *http.Transport
	mu          sync.Mutex
	made        *http.Transport
	from        *material
}

func (t *transport) RoundTrip(r *http.Request) (*http.Response, error) {
	return t.now().RoundTrip(r)
}

func (t *transport) now() *http.Transport {
	current := t.certificate.current.Load()
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.from == current {
		return t.made
	}
	if t.made != nil {
		// Requests that are under way finish.
		t.made.CloseIdleConnections()
	}
	next := t.settings.Clone()
	next.ForceAttemptHTTP2 = false
	// HTTPS_PROXY is for the world outside. It does not know these services.
	next.Proxy = nil
	next.TLSClientConfig = &tls.Config{
		Certificates: []tls.Certificate{current.own},
		MinVersion:   tls.VersionTLS13,
		RootCAs:      current.roots,
	}
	t.made, t.from = next, current
	return next
}

// Register adds what alerts need.
func (c *Certificate) Register(r prometheus.Registerer) {
	r.MustRegister(
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "lobehub_internal_tls_not_after_seconds",
			Help: "When the certificate that this process uses for LobeHub's other services expires, as a Unix time.",
		}, func() float64 { return float64(c.current.Load().notAfter.Unix()) }),
		prometheus.NewCounterFunc(prometheus.CounterOpts{
			Name: "lobehub_internal_tls_reload_failures_total",
			Help: "Times that the files of the certificate could not be read or used, and the one in memory stayed in use.",
		}, func() float64 { return float64(c.failures.Load()) }),
	)
}
