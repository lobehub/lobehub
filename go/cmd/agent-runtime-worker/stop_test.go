package main

import (
	"crypto/rand"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
	"github.com/lobehub/lobehub/go/pkg/shutdown/shutdowntest"
)

func TestMain(m *testing.M) { shutdowntest.Main(m, start) }

func stoppable(t *testing.T, plan shutdown.Plan) (p *shutdowntest.Process, table shutdowntest.Port) {
	main, probes, token := shutdowntest.Address(t), shutdowntest.Address(t), rand.Text()+rand.Text()
	p = shutdowntest.Start(t, plan, probes, map[string]string{
		"AGENT_RUNTIME_WORKER_ADDR": main, observe.Addr: probes,
		"AGENT_RUNTIME_REDIS_URL": testredis.URL(t), "AGENT_RUNTIME_DEPLOYMENT_ID": rand.Text(), "DATABASE_URL": "postgres://nobody@127.0.0.1:1/none",
		"KEY_VAULTS_SECRET":      "q2ZfYtzVf5Zf0Wm1o2n8Ww1c2Yq3m4k5n6o7p8q9r0s=",
		"AGENT_RUNTIME_HOST_URL": "http://host.test", "AGENT_RUNTIME_HOST_RPC_URL": "http://rpc.test", "AGENT_RUNTIME_GATEWAY_INTERNAL_URL": "http://gate.test",
		"AGENT_RUNTIME_SERVICE_TOKEN": token, "AGENT_RUNTIME_HOST_RPC_TOKEN": rand.Text() + rand.Text(), "AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN": rand.Text() + rand.Text(),
	})
	header := []string{"Authorization: Bearer " + token, "Content-Type: application/json"}
	return p, shutdowntest.Port{Address: main, Method: "POST", Path: "/" + access.GetAccessTable, Body: "{}", Header: header}
}

func TestAStopThatTakesTooLong(t *testing.T) {
	const limit = 2 * time.Second
	p, table := stoppable(t, shutdown.Plan{Notice: limit / 4, Limit: limit})
	table.Slow(t)
	p.Overrun(t, limit)
}

// LobeHub Server calls whichever worker the name of the service leads to, also
// one without a turn.
func TestAStopLosesNothing(t *testing.T) {
	const notice = 2 * time.Second
	p, table := stoppable(t, shutdown.Plan{Notice: notice, Limit: time.Minute})
	main, header := table.Address, table.Header
	slow := table.Slow(t)
	p.Stop(t, notice, table,
		shutdowntest.Port{Address: main, Method: "POST", Path: agentruntimev1connect.TurnServiceGetViewProcedure, Body: `{"turnId":"none","visibility":"owner"}`, Header: header},
		shutdowntest.Port{Address: main, Method: "POST", Path: agentruntimev1connect.TurnServiceAttachTraceProcedure, Body: `{"turnId":"none","eventId":"e"}`, Header: header})
	if status, _, err := slow(); status != 200 || err != nil {
		t.Errorf("the slow request has status %d: %v", status, err)
	}
	if err := p.Wait(t, 15*time.Second); err != nil {
		t.Error(err)
	}
}
