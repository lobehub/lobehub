// Package host asks the main service for what only the product knows.
package host

import (
	"context"
	"net/http"
	"strings"
	"time"

	"connectrpc.com/connect"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/oidc/provider"
)

// timeout is shorter than what clients wait for a token, so that they get an
// answer they can act on.
const timeout = 5 * time.Second

// Client implements provider.Host.
type Client struct {
	rpc oidcv1connect.HostServiceClient
}

// New takes the address of HostService in the main service, and how the main
// service knows this one: by the token, or without one by the certificate that
// the transport shows. A nil transport is the usual one.
func New(address, token string, transport http.RoundTripper) *Client {
	authorize := connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			ctx, cancel := context.WithTimeout(ctx, timeout)
			defer cancel()
			if token != "" {
				r.Header().Set("Authorization", "Bearer "+token)
			}
			return next(ctx, r)
		}
	})
	// A redirect would hand the credential to another address.
	http := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return &Client{rpc: oidcv1connect.NewHostServiceClient(http, strings.TrimSuffix(address, "/"), connect.WithInterceptors(authorize))}
}

func (c *Client) Account(ctx context.Context, id string) (*provider.Account, error) {
	answer, err := c.rpc.ResolveAccount(ctx, &oidcv1.ResolveAccountRequest{AccountId: id})
	if err != nil {
		return nil, err
	}
	if !answer.GetActive() {
		return nil, nil
	}
	return &provider.Account{
		ID:            id,
		Name:          answer.Name,
		Picture:       answer.Picture,
		Email:         answer.Email,
		EmailVerified: answer.GetEmailVerified(),
	}, nil
}

func (c *Client) AuthorizeResource(ctx context.Context, client, resource string) (allowed bool, reason string, err error) {
	answer, err := c.rpc.AuthorizeResource(ctx, &oidcv1.AuthorizeResourceRequest{ClientId: client, Resource: resource})
	if err != nil {
		return false, "", err
	}
	return answer.GetAllowed(), answer.GetReason(), nil
}

func (c *Client) ClientAccess(ctx context.Context, client, account string) (bool, error) {
	answer, err := c.rpc.CheckClientAccess(ctx, &oidcv1.CheckClientAccessRequest{ClientId: client, AccountId: account})
	if err != nil {
		return false, err
	}
	return answer.GetAllowed(), nil
}
