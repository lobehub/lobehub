// Package identity finds out who sent a request. It checks the token with the
// public keys of the OIDC service, and the account and the workspace in the
// database. The main server has no part in it.
package identity

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/pkg/api/store/db"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

// Identity is a user, and the workspace that the request is about.
type Identity struct {
	UserID string
	// WorkspaceID is empty for the user's own data.
	WorkspaceID string
}

// Workspace is the workspace for a query, where the user's own data has none.
func (i Identity) Workspace() *string {
	if i.WorkspaceID == "" {
		return nil
	}
	return &i.WorkspaceID
}

type key struct{}

// With says who sent a request, for Of.
func With(ctx context.Context, who Identity) context.Context {
	return context.WithValue(ctx, key{}, who)
}

// Of returns who sent the request. It panics outside of one that Interceptor has
// let through, because a query without a user must not run.
func Of(ctx context.Context) Identity {
	who, ok := ctx.Value(key{}).(Identity)
	if !ok || who.UserID == "" {
		panic("nobody has checked who sent this request")
	}
	return who
}

// maxToken is far more than any token of the OIDC service.
const maxToken = 8 << 10

// login is an access token of one of LobeHub's own apps, for all of its API. What
// other apps get is for the public API, which knows their scopes.
var login = verify.Expect{
	Audience: "urn:lobehub:chat",
	Subject:  true,
	Claims:   []string{"client_id", "iat"},
	Check: func(claims verify.Claims) error {
		switch claims.String("client_id") {
		case "lobehub-cli", "lobehub-desktop", "lobehub-mobile":
		default:
			return errors.New("the app is not one of LobeHub's")
		}
		// The scopes of the API, such as "chat:read". A token with any is limited to
		// them, and no method here says yet which one it needs.
		if strings.Contains(claims.String("scope"), ":") {
			return errors.New("it is limited to some scopes")
		}
		// It is bound to a key, and nobody here checks the proof.
		if claims["cnf"] != nil {
			return errors.New("it needs a proof of possession")
		}
		return nil
	},
}

// Interceptor refuses every request whose sender is not known.
type Interceptor struct {
	tickets *verify.Verifier
	logins  *verify.Logins
	queries *db.Queries
}

// New checks tokens with the keys of this OIDC service.
func New(service oidcv1connect.TokenServiceClient, pool *pgxpool.Pool) *Interceptor {
	return &Interceptor{
		tickets: verify.New(verify.InternalKeys(service)),
		logins:  verify.NewLogins(service),
		queries: db.New(pool),
	}
}

// Ready tells whether tokens can be checked. Once they can, it stays so while the
// OIDC service does not answer.
func (i *Interceptor) Ready(ctx context.Context) error {
	return errors.Join(i.tickets.Load(ctx), i.logins.Load(ctx))
}

// tokenOf reads the token where clients of any API put it, or where LobeHub's
// apps do.
func tokenOf(headers http.Header) string {
	if scheme, token, _ := strings.Cut(headers.Get("Authorization"), " "); strings.EqualFold(scheme, "Bearer") {
		return strings.TrimSpace(token)
	}
	return strings.TrimSpace(headers.Get("Oidc-Auth"))
}

func (i *Interceptor) claims(ctx context.Context, token string) (verify.Claims, error) {
	if verify.UnverifiedIssuer(token) == verify.InternalIssuer {
		return i.tickets.Verify(ctx, token, verify.APITicket)
	}
	return i.logins.Verify(ctx, token, login)
}

// signIn tells the client to. The desktop app asks the user again only when it
// sees the header.
func signIn(reason string) error {
	refused := connect.NewError(connect.CodeUnauthenticated, errors.New(reason))
	refused.Meta().Set("X-Auth-Required", "true")
	return refused
}

func (i *Interceptor) authenticate(ctx context.Context, headers http.Header) (context.Context, error) {
	token := tokenOf(headers)
	if token == "" || len(token) > maxToken {
		return nil, signIn("sign in to use this")
	}
	claims, err := i.claims(ctx, token)
	if errors.Is(err, verify.ErrInvalid) {
		return nil, signIn(err.Error())
	}
	if err != nil {
		if ctx.Err() == nil {
			slog.ErrorContext(ctx, "the OIDC service does not say which keys are valid", "error", err)
		}
		// Never "unauthenticated", which would sign the user out.
		return nil, connect.NewError(connect.CodeUnavailable, errors.New("cannot check who you are right now, try again"))
	}

	who := Identity{UserID: claims.String("sub"), WorkspaceID: strings.TrimSpace(headers.Get("X-Workspace-Id"))}
	if who.UserID == "" {
		return nil, signIn("the token names no user")
	}
	sender, err := i.queries.GetSender(ctx, db.GetSenderParams{UserID: who.UserID, WorkspaceID: who.WorkspaceID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	issued, _ := claims["iat"].(float64)
	revoked := sender.SessionsRevokedAt
	// A token has no fraction of a second, so one of the same second still counts.
	if err != nil || sender.Banned || revoked != nil && int64(issued) < revoked.Unix() {
		return nil, signIn("the user is no longer signed in")
	}
	// As tRPC does: an app can still have a workspace open that the user has left.
	if !sender.IsMember {
		who.WorkspaceID = ""
	}
	return With(ctx, who), nil
}

func (i *Interceptor) WrapUnary(next connect.UnaryFunc) connect.UnaryFunc {
	return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
		ctx, err := i.authenticate(ctx, r.Header())
		if err != nil {
			return nil, err
		}
		return next(ctx, r)
	}
}

func (i *Interceptor) WrapStreamingClient(next connect.StreamingClientFunc) connect.StreamingClientFunc {
	return next
}

func (i *Interceptor) WrapStreamingHandler(next connect.StreamingHandlerFunc) connect.StreamingHandlerFunc {
	return func(ctx context.Context, conn connect.StreamingHandlerConn) error {
		ctx, err := i.authenticate(ctx, conn.RequestHeader())
		if err != nil {
			return err
		}
		return next(ctx, conn)
	}
}
