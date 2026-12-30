package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/mtls/mtlstest"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

func freeAddress(t *testing.T) string {
	t.Helper()
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer free.Close()
	return free.Addr().String()
}

type running struct {
	ports
	// main and probes are the addresses in the settings.
	main, probes string
	stop         func()
	ended        chan error
}

// serve runs the command with nothing but these settings and what every worker
// needs. The database is only connected to when a turn comes.
func serve(t *testing.T, env map[string]string) *running {
	t.Helper()
	it := &running{main: freeAddress(t), probes: freeAddress(t), ended: make(chan error, 1)}
	for _, name := range strings.Fields("GATEWAY_REQUEST_SECRET AGENT_RUNTIME_CONCURRENCY AGENT_RUNTIME_HOST_URL AGENT_RUNTIME_HOST_RPC_URL AGENT_RUNTIME_HOST_RPC_TOKEN AGENT_RUNTIME_SERVICE_TOKEN AGENT_RUNTIME_GATEWAY_INTERNAL_URL AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN AGENT_RUNTIME_S3_BUCKET INTERNAL_TLS_DIR INTERNAL_TLS_PORT") {
		t.Setenv(name, "")
	}
	for name, value := range map[string]string{
		"AGENT_RUNTIME_REDIS_URL": testredis.URL(t), "AGENT_RUNTIME_DEPLOYMENT_ID": rand.Text(), "DATABASE_URL": "postgres://nobody@127.0.0.1:1/none",
		"KEY_VAULTS_SECRET": "q2ZfYtzVf5Zf0Wm1o2n8Ww1c2Yq3m4k5n6o7p8q9r0s=", observe.Addr: it.probes, "AGENT_RUNTIME_WORKER_ADDR": it.main,
	} {
		t.Setenv(name, value)
	}
	for name, value := range env {
		t.Setenv(name, value)
	}
	ctx, cancel := context.WithCancel(t.Context())
	it.stop = cancel
	open := make(chan ports, 1)
	go func() {
		it.ended <- run(shutdown.New(ctx, shutdown.Plan{}), observe.NewRegistry(observe.Info{}), func(at ports) { open <- at })
	}()
	select {
	case it.ports = <-open:
	case err := <-it.ended:
		t.Fatal(err)
	}
	t.Cleanup(cancel)
	return it
}

func (it *running) end(t *testing.T) {
	t.Helper()
	it.stop()
	select {
	case err := <-it.ended:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("the worker does not leave")
	}
}

// status is 0 when nobody listens.
func status(client *http.Client, method, address, token string) int {
	r, _ := http.NewRequest(method, address, strings.NewReader("{}"))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+token)
	reply, err := client.Do(r)
	if err != nil {
		return 0
	}
	defer reply.Body.Close()
	_, _ = io.Copy(io.Discard, reply.Body)
	return reply.StatusCode
}

var client = &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}

// certificates also returns what gives the worker a new one.
func certificates(t *testing.T) (dir string, operator *mtls.Certificate, renew func()) {
	t.Helper()
	every := mtls.CheckEvery
	mtls.CheckEvery = 20 * time.Millisecond
	t.Cleanup(func() { mtls.CheckEvery = every })
	ca := mtlstest.NewCA(t)
	dir, other := t.TempDir(), t.TempDir()
	mtlstest.Write(t, dir, ca.Production(t, "agent-runtime"), ca)
	mtlstest.Write(t, other, ca.Production(t, "operator"), ca)
	operator, err := mtls.Open(other)
	if err != nil {
		t.Fatal(err)
	}
	return dir, operator, func() { mtlstest.Write(t, dir, ca.Production(t, "agent-runtime"), ca) }
}

// The settings of production: a certificate, three addresses and no token.
func TestAWorkerWithACertificateOnly(t *testing.T) {
	dir, operator, renew := certificates(t)
	_, port, _ := net.SplitHostPort(freeAddress(t))
	it := serve(t, map[string]string{
		mtls.DirVariable: dir, mtls.PortVariable: port,
		"AGENT_RUNTIME_HOST_RPC_URL": "https://rpc.test", "AGENT_RUNTIME_GATEWAY_INTERNAL_URL": "https://gate.test",
	})
	if it.ports.main != nil || status(client, "GET", "http://"+it.main+"/healthz", "") != 0 {
		t.Error("the port for tokens is open")
	}
	probe := func(path string) int { return status(client, "GET", "http://"+it.probes+path, "") }
	if a, b, c := probe("/healthz"), probe("/readyz"), probe("/metrics"); a != 200 || b != 200 || c != 200 {
		t.Error("probes", a, b, c)
	}
	table := "https://localhost:" + port + "/" + access.GetAccessTable
	shown := &http.Client{Timeout: 5 * time.Second, Transport: operator.Transport()}
	if got := status(shown, "POST", table, ""); got != 200 {
		t.Error("the table has status", got)
	}
	insecure := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	if got := status(insecure, "POST", table, ""); got != 0 {
		t.Error("without a certificate the status is", got)
	}
	before := mtlstest.Shown(t, "localhost:"+port)
	renew()
	mtlstest.Renewed(t, "localhost:"+port, before)
	if got := status(shown, "POST", table, ""); got != 200 {
		t.Error("with a new certificate the table has status", got)
	}

	// A caller that is not done holds the process. The probes answer until then.
	shown.CloseIdleConnections()
	finish := mtlstest.Hold(t, shown, table)
	it.stop()
	for end := time.Now().Add(5 * time.Second); probe("/readyz") != 503; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("still ready")
		}
	}
	if got := probe("/healthz"); got != 200 {
		t.Error("while the worker leaves its health is", got)
	}
	if got := finish(); got != 200 {
		t.Error("the last caller got", got)
	}
	it.end(t)
	if got := probe("/healthz"); got != 0 {
		t.Error("the probes are still there:", got)
	}
}

func TestThePortForTokens(t *testing.T) {
	token := rand.Text() + rand.Text()
	env := map[string]string{
		"AGENT_RUNTIME_HOST_URL": "http://host.test", "AGENT_RUNTIME_HOST_RPC_URL": "http://rpc.test", "AGENT_RUNTIME_GATEWAY_INTERNAL_URL": "http://gate.test",
		"AGENT_RUNTIME_SERVICE_TOKEN": token, "AGENT_RUNTIME_HOST_RPC_TOKEN": rand.Text() + rand.Text(), "AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN": rand.Text() + rand.Text(),
	}
	check := func(t *testing.T, it *running) {
		t.Helper()
		table := "http://" + it.main + "/" + access.GetAccessTable
		if a, b := status(client, "POST", table, token), status(client, "POST", table, "other"); a != 200 || b != 401 {
			t.Error("the table has status", a, b)
		}
		if a, b := status(client, "GET", "http://"+it.main+"/healthz", ""), status(client, "GET", "http://"+it.main+"/readyz", ""); a != 200 || b != 200 {
			t.Error("probes", a, b)
		}
		it.end(t)
	}
	t.Run("alone", func(t *testing.T) {
		it := serve(t, env)
		if it.internal != nil {
			t.Error("there is a port for certificates")
		}
		check(t, it)
	})
	t.Run("next to the one for certificates", func(t *testing.T) {
		dir, operator, _ := certificates(t)
		_, port, _ := net.SplitHostPort(freeAddress(t))
		env[mtls.DirVariable], env[mtls.PortVariable] = dir, port
		it := serve(t, env)
		if got := status(&http.Client{Transport: operator.Transport()}, "POST", "https://localhost:"+port+"/"+access.GetAccessTable, ""); got != 200 {
			t.Error("the table has status", got)
		}
		check(t, it)
	})
}

func TestACertificateThatCannotBeReadEndsTheStart(t *testing.T) {
	t.Setenv(mtls.DirVariable, t.TempDir())
	if err := run(shutdown.New(t.Context(), shutdown.Plan{}), observe.NewRegistry(observe.Info{}), func(ports) { t.Error("listening") }); err == nil || !strings.Contains(err.Error(), mtls.DirVariable) {
		t.Error(err)
	}
}

// The turns of the worker end first, and a stop that comes meanwhile does not
// hide why it had to leave.
func TestAPortThatClosesIsTheReasonToLeave(t *testing.T) {
	serve(t, map[string]string{
		"AGENT_RUNTIME_HOST_URL": "http://host.test", "AGENT_RUNTIME_HOST_RPC_URL": "http://rpc.test", "AGENT_RUNTIME_GATEWAY_INTERNAL_URL": "http://gate.test",
		"AGENT_RUNTIME_SERVICE_TOKEN": rand.Text() + rand.Text(), "AGENT_RUNTIME_HOST_RPC_TOKEN": rand.Text() + rand.Text(), "AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN": rand.Text() + rand.Text(),
	}).end(t)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	err := run(shutdown.New(ctx, shutdown.Plan{}), observe.NewRegistry(observe.Info{}), func(at ports) {
		at.main.Close()
		time.Sleep(200 * time.Millisecond)
		stop()
	})
	if !errors.Is(err, net.ErrClosed) {
		t.Errorf("got %v", err)
	}
}
