package main

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
	"github.com/lobehub/lobehub/go/pkg/shutdown/shutdowntest"
)

const done = `{"type":"agent_runtime_end","data":{"reason":"done"},"timestamp":1811000000001,"stepIndex":0}`

func TestMain(m *testing.M) { shutdowntest.Main(m, start) }

func stoppable(t *testing.T, plan shutdown.Plan) (p *shutdowntest.Process, session shutdowntest.Port, main, token string) {
	main, public, probes, token := shutdowntest.Address(t), shutdowntest.Address(t), shutdowntest.Address(t), secret()
	p = shutdowntest.Start(t, plan, probes, map[string]string{
		"AGENT_RUNTIME_GATEWAY_ADDR": main, "AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR": public, observe.Addr: probes,
		"AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN": token, "AGENT_RUNTIME_GATEWAY_JWKS_URL": published(t),
		"AGENT_RUNTIME_REDIS_URL": testredis.URL(t), "AGENT_RUNTIME_DEPLOYMENT_ID": secret(),
		"AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN": secret(), "AGENT_RUNTIME_HOST_URL": "http://127.0.0.1:1",
	})
	return p, shutdowntest.Port{
		Address: public, Method: "POST", Path: "/agent-runtime/v1/devices/test/sessions", Body: `{"version":1}`, Want: http.StatusCreated,
		Header: []string{"Authorization: Bearer " + testticket.Device(t, "actor", "test")},
	}, main, token
}

func TestAStopThatTakesTooLong(t *testing.T) {
	const limit = 2 * time.Second
	p, session, _, _ := stoppable(t, shutdown.Plan{Notice: limit / 4, Limit: limit})
	session.Slow(t)
	p.Overrun(t, limit)
}

// A worker publishes to a gateway for as long as its turn runs, and a new turn
// or device can get to one that was just told to stop.
func TestAStopLosesNothing(t *testing.T) {
	const notice = 3 * time.Second
	p, session, main, token := stoppable(t, shutdown.Plan{Notice: notice, Limit: time.Minute})
	open := func(operation string) (*agentgateway.Publisher, error) {
		return agentgateway.Open(t.Context(), "http://"+main, token, "", nil, agentgateway.Init{OperationID: operation, StreamID: "s", UserID: "owner", TopicID: "t", Epoch: 1, RouteVersion: 1})
	}
	publisher, err := open("before")
	if err != nil {
		t.Fatal(err)
	}
	defer publisher.Close()
	slow := session.Slow(t)
	during := make(chan error, 1)
	time.AfterFunc(notice/2, func() {
		later, err := open("during")
		if err == nil {
			err = later.End(t.Context(), "end", json.RawMessage(done))
		}
		during <- err
	})
	p.Stop(t, notice, session,
		shutdowntest.Port{Address: main, Method: "GET", Path: "/internal/v1/route", Header: []string{"Authorization: Bearer " + token}})
	if err := <-during; err != nil {
		t.Error("a turn could not publish while others may not know of the stop:", err)
	}
	if status, _, err := slow(); status == 0 || err != nil {
		t.Errorf("the slow request has status %d: %v", status, err)
	}
	if err := publisher.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Error("the stream from before was cut:", err)
	}
	if err := p.Wait(t, 15*time.Second); err != nil {
		t.Error(err)
	}
}
