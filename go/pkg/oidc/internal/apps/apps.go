// Package apps manages the OAuth apps that users create on LobeHub's settings
// page.
package apps

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
	"github.com/lobehub/lobehub/go/pkg/oidc/store/db"
)

const registrationTokenTTL = 24 * time.Hour

var defaultScopes = []string{"openid", "profile", "email", "offline_access"}

var (
	// ErrNotFound means that the owner has no such app.
	ErrNotFound = errors.New("app not found")
	// ErrNoSecret means that the app does not use a secret.
	ErrNoSecret = errors.New("the app does not use a secret")
)

// Owner is who an app belongs to: a workspace, or a user without one.
type Owner struct {
	UserID      string
	WorkspaceID string
}

func (o Owner) workspace() *string {
	if o.WorkspaceID == "" {
		return nil
	}
	return &o.WorkspaceID
}

type Apps struct {
	store       *store.Store
	vault       *keys.Vault
	atPublicURL bool
}

// New manages the apps. With atPublicURL, the owners of new ones are told to use
// the service's own domain.
func New(state *store.Store, vault *keys.Vault, atPublicURL bool) *Apps {
	return &Apps{store: state, vault: vault, atPublicURL: atPublicURL}
}

func (a *Apps) List(ctx context.Context, owner Owner) ([]db.OidcClient, error) {
	return a.store.Queries().ListOwnedClients(ctx, db.ListOwnedClientsParams{WorkspaceID: owner.workspace(), UserID: &owner.UserID})
}

func (a *Apps) Get(ctx context.Context, owner Owner, id string) (*db.OidcClient, error) {
	row, err := a.store.Queries().GetOwnedClient(ctx, db.GetOwnedClientParams{ID: id, WorkspaceID: owner.workspace(), UserID: &owner.UserID})
	if store.Missing(err) {
		return nil, ErrNotFound
	}
	return &row, err
}

// Settings are what the owner decides. Nil keeps a setting, or leaves it at its
// default in a new app.
type Settings struct {
	Name, Description *string
	// LogoURI is removed with "".
	LogoURI      *string
	RedirectURIs []string
	Scopes       []string
}

// Create adds an app. One for the web signs in with a redirect and proves its
// identity with a secret. Any other signs in with a user code, and runs where
// it cannot keep a secret. The secret is only returned here.
func (a *Apps) Create(ctx context.Context, owner Owner, web, withSecret bool, settings Settings) (app *db.OidcClient, secret string, err error) {
	enabled := true
	row := db.CreateClientParams{
		ID: "lca_" + randomName(24), Name: *settings.Name, Description: settings.Description, LogoUri: settings.LogoURI,
		Scopes: settings.Scopes, UserID: &owner.UserID, WorkspaceID: owner.workspace(), Enabled: &enabled,
		Grants:       []string{clients.GrantDeviceCode, clients.GrantRefreshToken},
		RedirectUris: []string{}, ResponseTypes: []string{}, AtPublicUrl: a.atPublicURL,
	}
	method, kind := "none", "native"
	if web {
		method, kind = "client_secret_post", "web"
		row.Grants, row.ResponseTypes = []string{clients.GrantAuthorizationCode, clients.GrantRefreshToken}, []string{"code"}
		if settings.RedirectURIs != nil {
			row.RedirectUris = settings.RedirectURIs
		}
		if withSecret {
			var encrypted string
			secret, encrypted = a.newSecret()
			row.ClientSecret = &encrypted
		}
	}
	row.TokenEndpointAuthMethod, row.ApplicationType = &method, &kind
	if row.Scopes == nil {
		row.Scopes = defaultScopes
	}
	created, err := a.store.Queries().CreateClient(ctx, row)
	return &created, secret, err
}

func (a *Apps) Update(ctx context.Context, owner Owner, id string, settings Settings) error {
	app, err := a.Get(ctx, owner, id)
	if err != nil {
		return err
	}
	if app.ApplicationType == nil || *app.ApplicationType != "web" {
		// The others never redirect, and nothing must make them.
		settings.RedirectURIs = nil
	}
	return a.store.Queries().UpdateClient(ctx, db.UpdateClientParams{
		ID: app.ID, Name: settings.Name, Description: settings.Description, LogoUri: settings.LogoURI,
		RedirectUris: settings.RedirectURIs, Scopes: settings.Scopes,
	})
}

func (a *Apps) SetEnabled(ctx context.Context, owner Owner, id string, enabled bool) error {
	app, err := a.Get(ctx, owner, id)
	if err != nil {
		return err
	}
	return a.store.Queries().SetClientEnabled(ctx, db.SetClientEnabledParams{ID: app.ID, Enabled: &enabled})
}

// MarkIssuerMigrated records that the app has moved to the issuer of new apps.
func (a *Apps) MarkIssuerMigrated(ctx context.Context, owner Owner, id string) error {
	app, err := a.Get(ctx, owner, id)
	if err != nil {
		return err
	}
	return a.store.Queries().SetClientIssuerMigrated(ctx, app.ID)
}

// RotateSecret gives an app its first secret or a new one, and returns it.
func (a *Apps) RotateSecret(ctx context.Context, owner Owner, id string) (string, error) {
	app, err := a.Get(ctx, owner, id)
	if err != nil {
		return "", err
	}
	if method := app.TokenEndpointAuthMethod; method == nil || !strings.HasPrefix(*method, "client_secret") {
		return "", ErrNoSecret
	}
	secret, encrypted := a.newSecret()
	return secret, a.store.Queries().SetClientSecret(ctx, db.SetClientSecretParams{ID: app.ID, ClientSecret: &encrypted})
}

// Delete removes an app with everything issued to it.
func (a *Apps) Delete(ctx context.Context, owner Owner, id string) error {
	app, err := a.Get(ctx, owner, id)
	if err != nil {
		return err
	}
	return a.store.DeleteClient(ctx, app.ID)
}

// CreateRegistrationToken lets a program register one app for the owner.
func (a *Apps) CreateRegistrationToken(ctx context.Context, owner Owner) (token string, expires time.Time, err error) {
	token, expires = randomSecret(), time.Now().Add(registrationTokenTTL).Truncate(time.Second)
	return token, expires, a.store.SaveRegistrationToken(ctx, token, store.RegistrationOwner(owner), expires)
}

func (a *Apps) newSecret() (secret, encrypted string) {
	secret = "lcs_" + randomSecret()
	return secret, a.vault.Encrypt(secret)
}

func randomSecret() string {
	raw := make([]byte, 32)
	_, _ = rand.Read(raw) // never fails
	return base64.RawURLEncoding.EncodeToString(raw)
}

const letters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

func randomName(length int) string {
	out := make([]byte, 0, length)
	raw := make([]byte, 2*length)
	for {
		_, _ = rand.Read(raw)
		for _, it := range raw {
			// The last values would make some letters more likely.
			if int(it) >= 256/len(letters)*len(letters) {
				continue
			}
			if out = append(out, letters[int(it)%len(letters)]); len(out) == length {
				return string(out)
			}
		}
	}
}
