package rpc

import (
	"context"

	"google.golang.org/protobuf/types/known/timestamppb"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

type grants struct {
	store *store.Store
}

func (s *grants) ListGrants(ctx context.Context, r *oidcv1.ListGrantsRequest) (*oidcv1.ListGrantsResponse, error) {
	if r.GetAccountId() == "" {
		return nil, invalid("account_id is empty")
	}
	found, err := s.store.GrantsOfUser(ctx, r.GetAccountId())
	if err != nil {
		return nil, err
	}
	out := &oidcv1.ListGrantsResponse{}
	for _, it := range found {
		out.Grants = append(out.Grants, &oidcv1.Grant{
			Id:        it.ID,
			ClientId:  it.ClientID,
			Scopes:    it.Scopes(),
			Resources: it.Resources,
			CreatedAt: &timestamppb.Timestamp{Seconds: it.IssuedAt},
			Issuer:    it.Issuer,
		})
	}
	return out, nil
}

func (s *grants) RevokeGrant(ctx context.Context, r *oidcv1.RevokeGrantRequest) (*oidcv1.RevokeGrantResponse, error) {
	grant, err := s.store.Grant(ctx, r.GetGrantId())
	if err != nil {
		return nil, err
	}
	if grant == nil || grant.AccountID != r.GetAccountId() {
		return nil, notFound("grant")
	}
	return &oidcv1.RevokeGrantResponse{}, s.store.RevokeGrant(ctx, grant.ID)
}

func (s *grants) RevokeUser(ctx context.Context, r *oidcv1.RevokeUserRequest) (*oidcv1.RevokeUserResponse, error) {
	if r.GetAccountId() == "" {
		return nil, invalid("account_id is empty")
	}
	return &oidcv1.RevokeUserResponse{}, s.store.RevokeUser(ctx, r.GetAccountId())
}
