// Package access decides which of LobeHub's services may call which method of
// another one. The main service does the same in packages/proto/src/server.ts.
package access

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"github.com/prometheus/client_golang/prometheus"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"

	"github.com/lobehub/lobehub/go/caller"
	accessv1 "github.com/lobehub/lobehub/go/gen/lobehub/access/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/access/v1/accessv1connect"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
)

// Table names the services that may call a method. A method is the full name of
// an RPC, such as "lobehub.loop.v1.TurnService/Start", or an HTTP method with a
// path in the form of http.ServeMux, such as "GET /internal/v1/route". One that
// nobody calls has an empty list, and one that is missing is refused. Only
// ForwardedLogins stands for more than one address.
//
// A service has one table, in its code, and nothing at run time changes it.
type Table map[string][]string

// AnyService in a table is every service that proves who it is. Only
// GetAccessTable may be open like this.
const AnyService = "*"

// GetAccessTable is the method that answers with the table.
const GetAccessTable = accessv1connect.AccessServiceName + "/GetAccessTable"

// ForwardedLogins are the requests of clients that sign in, which the main
// service passes on to the OIDC service: any method, and everything below.
const ForwardedLogins = "/oidc/*"

// pattern is a line in the form of http.ServeMux.
func pattern(method string) string {
	switch {
	case method == ForwardedLogins:
		return strings.TrimSuffix(method, "*")
	case strings.Contains(method, "*"):
		panic("the access table opens everything below " + method)
	case isRPC(method):
		return "/" + method
	default:
		return method
	}
}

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
	// RefusedHeader is set on the answer to a caller that may not do this, unless
	// it is empty. Who passes on requests tells it from an answer to them.
	RefusedHeader string
}

// rule is a line of the table.
type rule struct {
	method  string
	callers []string
}

func (rule) ServeHTTP(http.ResponseWriter, *http.Request) {}

func isRPC(method string) bool { return !strings.ContainsAny(method, " *") }

// Guard lets the requests through that the table allows, and refuses the others
// before anything of them is read. The next handler finds the caller with
// caller.Name. Like http.ServeMux it panics for a method that is not one, and
// also when the table opens more than it may.
func (t Table) Guard(door Door, requests *Requests, next http.Handler) http.Handler {
	rules, errs := http.NewServeMux(), connect.NewErrorWriter()
	for method, callers := range t {
		if slices.Contains(callers, AnyService) && method != GetAccessTable {
			panic("the access table opens " + method + " to any service")
		}
		rules.Handle(pattern(method), rule{method, callers})
	}
	refuse := func(w http.ResponseWriter, r *http.Request, code connect.Code, status int, message string) {
		if door.RefusedHeader != "" && status != http.StatusNotFound {
			w.Header().Set(door.RefusedHeader, "1")
		}
		// It takes every GET for one of an RPC, which it is not here.
		if r.Method == http.MethodPost && errs.IsSupported(r) {
			_ = errs.Write(w, r, connect.NewError(code, errors.New(message)))
		} else {
			http.Error(w, message, status)
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := door.Caller(r)
		// For a path that is not in its shortest form this is a redirect, not a rule.
		match, _ := rules.Handler(r)
		it, known := match.(rule)
		method, outcome := it.method, "refused"
		if !known {
			method = "unknown"
		}
		allowed := known && name != "" && (slices.Contains(it.callers, name) || slices.Contains(it.callers, AnyService))
		if allowed {
			outcome = "accepted"
		}
		requests.total.WithLabelValues(door.Transport, name, method, outcome).Inc()
		switch {
		case allowed:
			next.ServeHTTP(w, r.WithContext(caller.With(r.Context(), name)))
		case name == "":
			refuse(w, r, connect.CodeUnauthenticated, http.StatusUnauthorized, "unknown caller")
		case !known:
			refuse(w, r, connect.CodeUnimplemented, http.StatusNotFound, "no such method")
		default:
			refuse(w, r, connect.CodePermissionDenied, http.StatusForbidden, "not for "+name)
		}
	})
}

// Check compares the table with the RPC methods that a mux answers, and fails
// when one of them has no line, or a line has no method. It is for the start:
// a deployment adds methods and lines of its own.
func (t Table) Check(mux *http.ServeMux) error {
	mounted := func(method string) string {
		_, found := mux.Handler(&http.Request{Method: http.MethodPost, URL: &url.URL{Path: "/" + method}})
		return found
	}
	served := map[string]bool{}
	protoregistry.GlobalFiles.RangeFiles(func(file protoreflect.FileDescriptor) bool {
		for i := range file.Services().Len() {
			service := file.Services().Get(i)
			for j := range service.Methods().Len() {
				method := fmt.Sprintf("%s/%s", service.FullName(), service.Methods().Get(j).Name())
				if mounted(method) != "" {
					served[method] = true
				}
			}
		}
		return true
	})
	var wrong []string
	for method := range served {
		if _, listed := t[method]; !listed {
			wrong = append(wrong, method)
		}
	}
	for method := range t {
		// The second is a handler that is not generated.
		if isRPC(method) && !served[method] && mounted(method) != "/"+method {
			wrong = append(wrong, method)
		}
	}
	if len(wrong) > 0 {
		slices.Sort(wrong)
		return fmt.Errorf("not both a method and a line of the access table: %s", strings.Join(wrong, ", "))
	}
	return nil
}

// Service is what a process says about itself next to its table.
type Service struct {
	Name string
	// Environment is that of its certificate, or empty without one.
	Environment string
	Version     string
	// TokenTypes says for IssueToken who may ask for which type of token.
	TokenTypes map[string][]string
}

// issueToken is the only method that decides more than the table does.
const issueToken = oidcv1connect.TokenServiceName + "/IssueToken"

// Handler answers AccessService. It belongs behind Guard, like every method.
func (t Table) Handler(service Service) (path string, handler http.Handler) {
	answer := &accessv1.GetAccessTableResponse{Service: service.Name, Environment: service.Environment, Version: service.Version}
	for _, method := range slices.Sorted(maps.Keys(t)) {
		rule := &accessv1.AccessRule{
			Method:     method,
			Callers:    slices.DeleteFunc(slices.Clone(t[method]), func(it string) bool { return it == AnyService }),
			AnyService: slices.Contains(t[method], AnyService),
		}
		if method == issueToken {
			for _, name := range slices.Sorted(maps.Keys(service.TokenTypes)) {
				rule.TokenTypes = append(rule.TokenTypes, &accessv1.TokenTypeRule{Type: name, Callers: service.TokenTypes[name]})
			}
		}
		answer.Rules = append(answer.Rules, rule)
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
