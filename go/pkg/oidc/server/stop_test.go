package server_test

import (
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/server"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
	"github.com/lobehub/lobehub/go/pkg/shutdown/shutdowntest"
)

func TestMain(m *testing.M) {
	shutdowntest.Main(m, func(plan shutdown.Plan) { server.Start(business.Default(), plan) })
}

func stoppable(t *testing.T, plan shutdown.Plan) (p *shutdowntest.Process, call shutdowntest.Port, public string) {
	internal, public, probes := shutdowntest.Address(t), shutdowntest.Address(t), shutdowntest.Address(t)
	env := environment(open(t).URL)
	env["OIDC_INTERNAL_ADDR"], env["OIDC_PUBLIC_ADDR"], env["OIDC_PUBLIC_URL"], env["OIDC_METRICS_ADDR"] = internal, public, "https://oidc.lobehub.test", probes
	return shutdowntest.Start(t, plan, probes, env), shutdowntest.Port{
		Address: internal, Method: "POST", Path: "/lobehub.oidc.v1.InteractionService/DescribeClient", Body: `{"clientId":"lobehub-desktop"}`,
		Header: []string{"Authorization: Bearer " + token, "Content-Type: application/json"},
	}, public
}

func TestAStopThatTakesTooLong(t *testing.T) {
	const limit = 2 * time.Second
	p, call, _ := stoppable(t, shutdown.Plan{Notice: limit / 4, Limit: limit})
	call.Slow(t)
	p.Overrun(t, limit)
}

func TestAStopLosesNothing(t *testing.T) {
	const notice = 2 * time.Second
	p, call, public := stoppable(t, shutdown.Plan{Notice: notice, Limit: time.Minute})
	slow := call.Slow(t)
	p.Stop(t, notice, call, shutdowntest.Port{Address: public, Method: "GET", Path: "/healthz"},
		// Without a port for metrics the platform probes this one.
		shutdowntest.Port{Address: call.Address, Method: "GET", Path: "/healthz"})
	if status, _, err := slow(); status != 200 || err != nil {
		t.Errorf("the slow request has status %d: %v", status, err)
	}
	if err := p.Wait(t, 15*time.Second); err != nil {
		t.Error(err)
	}
}
