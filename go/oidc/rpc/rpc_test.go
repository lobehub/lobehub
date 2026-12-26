package rpc

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"
)

// A deployment's own code can ask other services, and pass on their errors.
func TestOnlyRefusalsAreWrittenForTheCaller(t *testing.T) {
	for _, test := range []struct {
		err     error
		code    connect.Code
		message string
	}{
		{notFound("app"), connect.CodeNotFound, "app not found"},
		{errors.New("dial tcp 10.0.0.1:5432"), connect.CodeUnavailable, "the service cannot answer right now"},
		{connect.NewError(connect.CodePermissionDenied, errors.New("dial tcp 10.0.0.1:80")), connect.CodeUnavailable, "the service cannot answer right now"},
	} {
		call := unexpected().WrapUnary(func(context.Context, connect.AnyRequest) (connect.AnyResponse, error) { return nil, test.err })
		_, err := call(t.Context(), connect.NewRequest(&struct{}{}))
		var got *connect.Error
		if !errors.As(err, &got) || got.Code() != test.code || got.Message() != test.message {
			t.Errorf("%v: got %v", test.err, err)
		}
	}
}
