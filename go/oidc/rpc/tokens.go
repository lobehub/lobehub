package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/oidc/provider"
	"github.com/lobehub/lobehub/go/oidc/tokens"
	"github.com/lobehub/lobehub/go/verify"
)

// maxUsages bounds one report.
const maxUsages = 1000

type tokenService struct {
	oidc     *provider.Provider
	registry *tokens.Registry
	usage    func(context.Context, business.Usage)
}

func (s *tokenService) IssueToken(ctx context.Context, q *oidcv1.IssueTokenRequest) (*oidcv1.IssueTokenResponse, error) {
	request := tokens.Request{Caller: caller.Name(ctx), Type: q.GetType(), Subject: q.GetSubject(), Claims: q.GetClaims().AsMap()}
	if q.GetTtl() != nil {
		ttl := q.GetTtl().AsDuration()
		request.TTL = &ttl
	}
	token, expires, err := s.registry.Issue(request)
	failed := func(code connect.Code) error {
		s.usage(ctx, business.Usage{Kind: "failure", TokenType: q.GetType(), Verifier: "issue-token", Problem: code.String(), Count: 1})
		return refuse(code, err)
	}
	switch {
	case errors.Is(err, tokens.ErrUnknownType):
		return nil, notFound("token type")
	case errors.Is(err, tokens.ErrCaller):
		return nil, failed(connect.CodePermissionDenied)
	case err != nil:
		return nil, failed(connect.CodeInvalidArgument)
	}
	s.usage(ctx, business.Usage{Kind: "internal-token", TokenType: q.GetType(), Count: 1})
	return &oidcv1.IssueTokenResponse{Token: token, ExpiresAt: timestamppb.New(expires)}, nil
}

func (s *tokenService) CheckToken(_ context.Context, q *oidcv1.CheckTokenRequest) (*oidcv1.CheckTokenResponse, error) {
	claims, err := s.registry.Check(q.GetType(), q.GetToken())
	switch {
	case errors.Is(err, tokens.ErrUnknownType):
		return nil, notFound("token type")
	case errors.Is(err, verify.ErrInvalid):
		return &oidcv1.CheckTokenResponse{}, nil
	case err != nil:
		return nil, err
	}
	out, err := structpb.NewStruct(claims)
	if err != nil {
		return nil, err
	}
	return &oidcv1.CheckTokenResponse{Active: true, Claims: out}, nil
}

func (s *tokenService) GetInternalKeys(context.Context, *oidcv1.GetInternalKeysRequest) (*oidcv1.GetInternalKeysResponse, error) {
	set, err := json.Marshal(s.registry.Keys())
	return &oidcv1.GetInternalKeysResponse{Jwks: string(set)}, err
}

func (s *tokenService) GetLoginKeys(context.Context, *oidcv1.GetLoginKeysRequest) (*oidcv1.GetLoginKeysResponse, error) {
	out := &oidcv1.GetLoginKeysResponse{}
	for _, it := range s.oidc.Issuers() {
		set, err := json.Marshal(it.Keys.Public())
		if err != nil {
			return nil, err
		}
		out.Issuers = append(out.Issuers, &oidcv1.LoginIssuer{Issuer: it.Issuer, Jwks: string(set)})
	}
	return out, nil
}

func (s *tokenService) ReportTokenUsage(ctx context.Context, q *oidcv1.ReportTokenUsageRequest) (*oidcv1.ReportTokenUsageResponse, error) {
	if len(q.GetUsages()) > maxUsages {
		return nil, invalid("the report is too long")
	}
	var issuers []string
	for _, it := range s.oidc.Issuers() {
		issuers = append(issuers, it.Issuer)
	}
	audiences := s.oidc.Audiences()
	for _, it := range q.GetUsages() {
		if it.GetCount() <= 0 {
			continue
		}
		accepted := tokens.Accepted{Issuer: it.GetIssuer(), Audiences: it.GetAudiences(), Purpose: it.GetPurpose()}
		s.usage(ctx, business.Usage{
			Kind:     "token-check",
			ClientID: it.GetClientId(),
			Issuer:   it.GetIssuer(),
			Verifier: it.GetVerifier(),
			Audience: strings.Join(slices.Sorted(slices.Values(it.GetAudiences())), " "),
			Purpose:  it.GetPurpose(),
			Problem:  s.registry.Problem(accepted, issuers, audiences),
			KeyID:    it.GetKeyId(),
			Count:    it.GetCount(),
		})
	}
	return &oidcv1.ReportTokenUsageResponse{}, nil
}
