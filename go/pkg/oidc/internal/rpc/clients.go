package rpc

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/apps"
	"github.com/lobehub/lobehub/go/pkg/oidc/store/db"
)

// clients checks no redirect URI or scope: LobeHub does that where it can tell
// the user what is wrong.
type clients struct {
	apps          *apps.Apps
	registrations bool
}

func ownerOf(owner *oidcv1.Owner) (apps.Owner, error) {
	if owner.GetAccountId() == "" {
		return apps.Owner{}, invalid("the account_id of the owner is empty")
	}
	return apps.Owner{UserID: owner.GetAccountId(), WorkspaceID: owner.GetWorkspaceId()}, nil
}

func appError(err error) error {
	switch {
	case errors.Is(err, apps.ErrNotFound):
		return notFound("app")
	case errors.Is(err, apps.ErrNoSecret):
		return refuse(connect.CodeFailedPrecondition, err)
	}
	return err
}

func stamp(at *time.Time) *timestamppb.Timestamp {
	if at == nil {
		return nil
	}
	return timestamppb.New(*at)
}

func text(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func describeApp(it *db.OidcClient) *oidcv1.App {
	return &oidcv1.App{
		Id: it.ID, Name: it.Name, Description: it.Description, LogoUri: it.LogoUri,
		RedirectUris: it.RedirectUris, GrantTypes: it.Grants, ResponseTypes: it.ResponseTypes, Scopes: it.Scopes,
		TokenEndpointAuthMethod: it.TokenEndpointAuthMethod, ApplicationType: it.ApplicationType,
		ClientUri: it.ClientUri, PolicyUri: it.PolicyUri, TosUri: it.TosUri,
		Enabled: it.Enabled, HasSecret: text(it.ClientSecret) != "", FirstParty: it.IsFirstParty,
		CreatorId: text(it.UserID), WorkspaceId: text(it.WorkspaceID),
		LastUsedAt: stamp(it.LastUsedAt), CreatedAt: stamp(&it.CreatedAt), UpdatedAt: stamp(&it.UpdatedAt),
		IssuerMigratedAt: stamp(it.IssuerMigratedAt),
	}
}

func (s *clients) ListClients(ctx context.Context, r *oidcv1.ListClientsRequest) (*oidcv1.ListClientsResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	found, err := s.apps.List(ctx, owner)
	if err != nil {
		return nil, err
	}
	out := &oidcv1.ListClientsResponse{}
	for i := range found {
		out.Apps = append(out.Apps, describeApp(&found[i]))
	}
	return out, nil
}

func (s *clients) GetClient(ctx context.Context, r *oidcv1.GetClientRequest) (*oidcv1.GetClientResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	app, err := s.apps.Get(ctx, owner, r.GetId())
	if err != nil {
		return nil, appError(err)
	}
	return &oidcv1.GetClientResponse{App: describeApp(app)}, nil
}

func (s *clients) CreateClient(ctx context.Context, r *oidcv1.CreateClientRequest) (*oidcv1.CreateClientResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	name := r.GetName()
	switch {
	case name == "":
		return nil, invalid("name is empty")
	case r.GetType() == oidcv1.AppType_APP_TYPE_UNSPECIFIED:
		return nil, invalid("type is not set")
	}
	app, secret, err := s.apps.Create(ctx, owner, r.GetType() == oidcv1.AppType_APP_TYPE_WEB, r.GetIssueSecret(), apps.Settings{
		Name: &name, Description: r.Description, LogoURI: r.LogoUri, RedirectURIs: r.GetRedirectUris(), Scopes: r.GetScopes(),
	})
	if err != nil {
		return nil, err
	}
	return &oidcv1.CreateClientResponse{App: describeApp(app), Secret: secret}, nil
}

// values keeps the difference between an empty list and none.
func values(list *oidcv1.StringList) []string {
	if list == nil {
		return nil
	}
	return append([]string{}, list.GetValues()...)
}

func (s *clients) UpdateClient(ctx context.Context, r *oidcv1.UpdateClientRequest) (*oidcv1.UpdateClientResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	err = s.apps.Update(ctx, owner, r.GetId(), apps.Settings{
		Name: r.Name, Description: r.Description, LogoURI: r.LogoUri,
		RedirectURIs: values(r.GetRedirectUris()), Scopes: values(r.GetScopes()),
	})
	return &oidcv1.UpdateClientResponse{}, appError(err)
}

func (s *clients) DeleteClient(ctx context.Context, r *oidcv1.DeleteClientRequest) (*oidcv1.DeleteClientResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	return &oidcv1.DeleteClientResponse{}, appError(s.apps.Delete(ctx, owner, r.GetId()))
}

func (s *clients) SetClientEnabled(ctx context.Context, r *oidcv1.SetClientEnabledRequest) (*oidcv1.SetClientEnabledResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	return &oidcv1.SetClientEnabledResponse{}, appError(s.apps.SetEnabled(ctx, owner, r.GetId(), r.GetEnabled()))
}

func (s *clients) MarkClientIssuerMigrated(ctx context.Context, r *oidcv1.MarkClientIssuerMigratedRequest) (*oidcv1.MarkClientIssuerMigratedResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	return &oidcv1.MarkClientIssuerMigratedResponse{}, appError(s.apps.MarkIssuerMigrated(ctx, owner, r.GetId()))
}

func (s *clients) RotateClientSecret(ctx context.Context, r *oidcv1.RotateClientSecretRequest) (*oidcv1.RotateClientSecretResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	secret, err := s.apps.RotateSecret(ctx, owner, r.GetId())
	if err != nil {
		return nil, appError(err)
	}
	return &oidcv1.RotateClientSecretResponse{Secret: secret}, nil
}

func (s *clients) CreateRegistrationToken(ctx context.Context, r *oidcv1.CreateRegistrationTokenRequest) (*oidcv1.CreateRegistrationTokenResponse, error) {
	owner, err := ownerOf(r.GetOwner())
	if err != nil {
		return nil, err
	}
	if !s.registrations {
		return nil, refuse(connect.CodeFailedPrecondition, errors.New("apps cannot register themselves on this server"))
	}
	token, expires, err := s.apps.CreateRegistrationToken(ctx, owner)
	if err != nil {
		return nil, err
	}
	return &oidcv1.CreateRegistrationTokenResponse{Token: token, ExpiresAt: timestamppb.New(expires)}, nil
}
