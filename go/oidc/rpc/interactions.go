package rpc

import (
	"context"
	"errors"

	"google.golang.org/protobuf/types/known/durationpb"
	"google.golang.org/protobuf/types/known/structpb"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/oidc/provider"
	"github.com/lobehub/lobehub/go/oidc/store"
)

type interactions struct {
	oidcv1connect.UnimplementedInteractionServiceHandler
	oidc *provider.Provider
}

// missing turns ErrNotFound into the answer for the caller.
func missing(what string, err error) error {
	if errors.Is(err, provider.ErrNotFound) {
		return notFound(what)
	}
	return err
}

func (s *interactions) find(ctx context.Context, ref *oidcv1.InteractionReference) (*store.Interaction, error) {
	cookie := ref.GetCookie()
	it, err := s.oidc.Interaction(ctx, provider.Reference{
		Value: cookie.GetValue(), Signature: cookie.GetSignature(), UID: ref.GetUid(),
	})
	return it, missing("interaction", err)
}

func (s *interactions) describe(ctx context.Context, id string) (*oidcv1.ClientInfo, error) {
	it, err := s.oidc.Describe(ctx, id)
	if err != nil {
		return nil, missing("client", err)
	}
	return &oidcv1.ClientInfo{
		ClientId: it.ID, Name: it.Name, LogoUri: it.LogoURI, PolicyUri: it.PolicyURI, BuiltIn: it.BuiltIn, OwnerId: it.Owner,
	}, nil
}

func (s *interactions) GetInteraction(ctx context.Context, r *oidcv1.GetInteractionRequest) (*oidcv1.GetInteractionResponse, error) {
	it, err := s.find(ctx, r.GetInteraction())
	if err != nil {
		return nil, err
	}
	params, err := structpb.NewStruct(it.Params)
	if err != nil {
		return nil, err
	}
	clientID, _ := it.Params["client_id"].(string)
	client, err := s.describe(ctx, clientID)
	if err != nil {
		return nil, err
	}
	out := &oidcv1.GetInteractionResponse{
		Uid: it.ID, Prompt: it.Prompt.Name, Params: params, Client: client, ForDevice: it.DeviceCode != "",
	}
	if it.Session != nil {
		out.SessionAccountId = it.Session.AccountID
	}
	out.LoginSubmitted = it.LastSubmission != nil && it.LastSubmission.Login != nil
	return out, nil
}

func (s *interactions) CompleteInteraction(ctx context.Context, r *oidcv1.CompleteInteractionRequest) (*oidcv1.CompleteInteractionResponse, error) {
	it, err := s.find(ctx, r.GetInteraction())
	if err != nil {
		return nil, err
	}
	var result store.Result
	account := r.GetLogin().GetAccountId() + r.GetConsent().GetAccountId() // one of them
	switch {
	case r.GetError() != nil:
		if r.GetError().GetCode() == "" {
			return nil, invalid("the code of the error is empty")
		}
		result.Error, result.ErrorDescription = r.GetError().GetCode(), r.GetError().GetDescription()
	case account == "":
		return nil, invalid("account_id is empty")
	case r.GetLogin() != nil:
		remember := true
		result.Login = &store.LoginResult{AccountID: account, Remember: &remember}
	default:
		grant, err := s.oidc.Approve(ctx, it, account)
		if err != nil {
			return nil, missing("client", err)
		}
		result.Consent = &store.ConsentResult{GrantID: grant}
	}
	next, err := s.oidc.Answer(ctx, it, result, account)
	if err != nil {
		return nil, err
	}
	return &oidcv1.CompleteInteractionResponse{ContinueUrl: next}, nil
}

func (s *interactions) DescribeClient(ctx context.Context, r *oidcv1.DescribeClientRequest) (*oidcv1.DescribeClientResponse, error) {
	client, err := s.describe(ctx, r.GetClientId())
	if err != nil {
		return nil, err
	}
	return &oidcv1.DescribeClientResponse{Client: client}, nil
}

func (s *interactions) CreatePairingCode(ctx context.Context, r *oidcv1.CreatePairingCodeRequest) (*oidcv1.CreatePairingCodeResponse, error) {
	if r.GetAccountId() == "" {
		return nil, invalid("account_id is empty")
	}
	code, err := s.oidc.PairingCode(ctx, r.GetAccountId())
	if err != nil {
		return nil, err
	}
	return &oidcv1.CreatePairingCodeResponse{
		Code: code.ID, ExpiresIn: &durationpb.Duration{Seconds: code.Expires - code.IssuedAt},
	}, nil
}

func (s *interactions) GetAuthorizationCodeResource(ctx context.Context, r *oidcv1.GetAuthorizationCodeResourceRequest) (*oidcv1.GetAuthorizationCodeResourceResponse, error) {
	resource, err := s.oidc.CodeResource(ctx, r.GetCode())
	return &oidcv1.GetAuthorizationCodeResourceResponse{Resource: resource}, err
}

func (s *interactions) ClearSession(ctx context.Context, r *oidcv1.ClearSessionRequest) (*oidcv1.ClearSessionResponse, error) {
	cookie := r.GetSession()
	cleared, worthless, err := s.oidc.ClearSession(ctx, cookie.GetValue(), cookie.GetSignature(), r.GetUnlessAccountId())
	return &oidcv1.ClearSessionResponse{Cleared: cleared, ExpireCookies: worthless}, err
}
