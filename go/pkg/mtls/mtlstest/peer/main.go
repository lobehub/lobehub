// Command peer is a service in Go for packages/proto/src/tls.interop.test.ts:
// it answers a service in Node, and calls it back.
package main

import (
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"

	"connectrpc.com/connect"
	"github.com/prometheus/client_golang/prometheus"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/mtls"
)

var table = access.Table{
	access.GetAccessTable: {access.AnyService},
	"GET /curves":         {"lobehub"},
	"GET /execute":        {"lobehub"},
	"POST /reload":        {"lobehub"},
}

func main() {
	certificate, err := mtls.Open(os.Getenv(mtls.DirVariable))
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	identity := certificate.Identity()
	mux.Handle(table.Handler(access.Service{Name: identity.Service, Environment: identity.Environment, Version: "test"}))
	client, hostURL := &http.Client{Transport: certificate.Transport()}, os.Getenv("HOST_URL")
	host := agentruntimev1connect.NewHostServiceClient(client, hostURL)
	// How the keys of a connection from Node and of one to Node were agreed.
	mux.HandleFunc("GET /curves", func(w http.ResponseWriter, r *http.Request) {
		answer, err := client.Get(hostURL)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		_ = answer.Body.Close()
		fmt.Fprintln(w, r.TLS.CurveID, answer.TLS.CurveID)
	})
	// Runs a tool in Node, and passes on what it reports.
	mux.HandleFunc("GET /execute", func(w http.ResponseWriter, r *http.Request) {
		request := &agentruntimev1.ExecuteToolRequest{ApiName: r.URL.Query().Get("api")}
		events, err := host.ExecuteTool(r.Context(), request)
		for err == nil && events.Receive() {
			fmt.Fprintln(w, events.Msg().GetProgress().GetContent())
			_ = http.NewResponseController(w).Flush()
		}
		if err == nil {
			err = events.Err()
		}
		if err != nil {
			fmt.Fprintln(w, connect.CodeOf(err), err)
		}
	})
	mux.HandleFunc("POST /reload", func(w http.ResponseWriter, _ *http.Request) {
		if changed, err := certificate.Reload(); !changed {
			http.Error(w, fmt.Sprint("no new certificate: ", err), http.StatusInternalServerError)
		}
	})

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	door := access.Door{Transport: "mtls", Caller: certificate.Caller}
	server := &http.Server{Handler: table.Guard(door, access.NewRequests(prometheus.NewRegistry()), mux)}
	go func() { log.Fatal(server.Serve(certificate.Listener(listener))) }()
	fmt.Println(listener.Addr().(*net.TCPAddr).Port)
	// Until the test is over.
	_, _ = io.Copy(io.Discard, os.Stdin)
}
