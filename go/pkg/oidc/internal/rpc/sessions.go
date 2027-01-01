package rpc

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/website"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

type sessions struct {
	cookie website.Cookie
	store  *store.Store
}

// CheckSession asks the database every time, so that a session ends at once.
func (s *sessions) CheckSession(ctx context.Context, q *oidcv1.CheckSessionRequest) (*oidcv1.CheckSessionResponse, error) {
	if s.cookie.Secret == "" {
		return nil, refuse(connect.CodeFailedPrecondition, errors.New("the OIDC service has no AUTH_SECRET"))
	}
	token := s.cookie.Token(q.GetCookie())
	if token == "" {
		return &oidcv1.CheckSessionResponse{}, nil
	}
	user, err := s.store.Queries().GetWebsiteSessionUser(ctx, token)
	if store.Missing(err) {
		return &oidcv1.CheckSessionResponse{}, nil
	}
	return &oidcv1.CheckSessionResponse{UserId: user}, err
}
