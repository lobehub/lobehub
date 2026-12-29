// Package access decides which of LobeHub's services may call which method of
// another one. The main service does the same in packages/proto/src/server.ts.
package access

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"github.com/prometheus/client_golang/prometheus"

	accessv1 "github.com/lobehub/lobehub/go/gen/lobehub/access/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/access/v1/accessv1connect"
)

// Table names the services that may call a method. A method is the full name of
// an RPC, such as "lobehub.loop.v1.TurnService/Start", or an HTTP method with a
// path in the form of http.ServeMux, such as "GET /internal/v1/route". One that
// nobody calls has an empty list, and one that is missing is refused.
//
// A service has one table, in its code, and nothing at run time changes it.
type Table map[string][]string

// AnyService in a table is every service that proves who it is. Only
// GetAccessTable may be open like this.
const AnyService = "*"

// GetAccessTable is the method that answers with the table.
const GetAccessTable = accessv1connect.AccessServiceName + "/GetAccessTable"

// Requests counts who has called what, for Prometheus.
type Requests struct{ total *prometheus.CounterVec }

func NewRequests(r prometheus.Registerer) *Requests {
	total := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "lobehub_internal_requests_total",
		Help: "Requests of LobeHub's other services, by the way they prove who they are. The caller is empty when nobody knows it.",
	}, []string{"transport", "caller", "method", "outcome"})
	r.MustRegister(total)
	return &Requests{total}
}

// Door is a port for LobeHub's other services.
type Door struct {
	// Transport is "mtls" or "token".
	Transport string
	// Caller names the service that sent a request, or returns "" for nobody that
	// is known.
	Caller func(*http.Request) string
}

// rule is a line of the table.
type rule struct {
	method  string
	callers []string
}

func (rule) ServeHTTP(http.ResponseWriter, *http.Request) {}

func isRPC(method string) bool { return !strings.Contains(method, " ") }

// Guard lets the requests through that the table allows, and refuses the others
// before anything of them is read. It panics when the table has a method that
// is not one, like http.ServeMux, or opens another one than GetAccessTable to
// any service.
func (t Table) Guard(door Door, requests *Requests, next http.Handler) http.Handler {
	rules, errs := http.NewServeMux(), connect.NewErrorWriter()
	for method, callers := range t {
		if slices.Contains(callers, AnyService) && method != GetAccessTable {
			panic("the access table opens " + method + " to any service")
		}
		pattern := method
		if isRPC(method) {
			pattern = "/" + method
		}
		rules.Handle(pattern, rule{method, callers})
	}
	refuse := func(w http.ResponseWriter, r *http.Request, code connect.Code, status int, message string) {
		if errs.IsSupported(r) {
			_ = errs.Write(w, r, connect.NewError(code, errors.New(message)))
		} else {
			http.Error(w, message, status)
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		caller := door.Caller(r)
		// For a path that is not in its shortest form this is a redirect, not a rule.
		match, _ := rules.Handler(r)
		it, known := match.(rule)
		method, outcome := it.method, "refused"
		if !known {
			method = "unknown"
		}
		allowed := known && caller != "" && (slices.Contains(it.callers, caller) || slices.Contains(it.callers, AnyService))
		if allowed {
			outcome = "accepted"
		}
		requests.total.WithLabelValues(door.Transport, caller, method, outcome).Inc()
		switch {
		case allowed:
			next.ServeHTTP(w, r)
		case caller == "":
			refuse(w, r, connect.CodeUnauthenticated, http.StatusUnauthorized, "unknown caller")
		case !known:
			refuse(w, r, connect.CodeUnimplemented, http.StatusNotFound, "no such method")
		default:
			refuse(w, r, connect.CodePermissionDenied, http.StatusForbidden, "not for "+caller)
		}
	})
}

// Service is what a process says about itself next to its table.
type Service struct {
	Name string
	// Environment is that of its certificate, or empty without one.
	Environment string
	Version     string
}

// Handler answers AccessService. It belongs behind Guard, like every method.
func (t Table) Handler(service Service) (path string, handler http.Handler) {
	answer := &accessv1.GetAccessTableResponse{Service: service.Name, Environment: service.Environment, Version: service.Version}
	for _, method := range slices.Sorted(maps.Keys(t)) {
		answer.Rules = append(answer.Rules, &accessv1.AccessRule{
			Method:     method,
			Callers:    slices.DeleteFunc(slices.Clone(t[method]), func(it string) bool { return it == AnyService }),
			AnyService: slices.Contains(t[method], AnyService),
		})
	}
	_, handler = accessv1connect.NewAccessServiceHandler(describer{answer}, connect.WithReadMaxBytes(1<<10))
	return accessv1connect.AccessServiceGetAccessTableProcedure, handler
}

type describer struct {
	answer *accessv1.GetAccessTableResponse
}

func (d describer) GetAccessTable(context.Context, *accessv1.GetAccessTableRequest) (*accessv1.GetAccessTableResponse, error) {
	return d.answer, nil
}
