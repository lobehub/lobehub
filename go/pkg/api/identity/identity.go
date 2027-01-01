// Package identity finds out who sent a request, by what LobeHub's apps show tRPC
// too: the access token of a login, or the cookie of the website. The OIDC service
// has the keys of the one and knows the sessions of the other. The account and the
// workspace are in the database. The main server has no part in it.
package identity

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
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

// maxCredential is far more than any token or cookie of a session has.
const maxCredential = 8 << 10

// login is an access token for all of LobeHub's API, which is what tRPC takes. One
// that is limited to some scopes is for the public API, which knows them.
var login = verify.Expect{
	Audience: "urn:lobehub:chat",
	Subject:  true,
	Claims:   []string{"client_id", "iat"},
	Check: func(claims verify.Claims) error {
		client := claims.String("client_id")
		// "chat:read" is a scope of the API, and "openid" none. An app that has
		// registered itself is limited even without any.
		if strings.Contains(claims.String("scope"), ":") || strings.HasPrefix(client, "lcd_") {
			return errors.New("it is limited to some scopes")
		}
		if claims["lobehub_owner"] != nil || claims.String("sub") == client {
			return errors.New("it is for an app and not for a user")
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
	logins   *verify.Logins
	sessions oidcv1connect.SessionServiceClient
	queries  *db.Queries
}

// New asks the OIDC service at this address, with the credential of the API
// service.
func New(http connect.HTTPClient, address, credential string, pool *pgxpool.Pool) *Interceptor {
	return &Interceptor{
		logins:   verify.NewLogins(verify.Client(http, address, credential)),
		sessions: oidcv1connect.NewSessionServiceClient(http, address, verify.Credential(credential)),
		queries:  db.New(pool),
	}
}

// Ready tells whether tokens can be checked. Once they can, it stays so while the
// OIDC service does not answer.
func (i *Interceptor) Ready(ctx context.Context) error { return i.logins.Load(ctx) }

// signIn tells the client to. The desktop app asks the user again only when it
// sees the header.
func signIn(reason string) error {
	refused := connect.NewError(connect.CodeUnauthenticated, errors.New(reason))
	refused.Meta().Set("X-Auth-Required", "true")
	return refused
}

// unknown is for when the OIDC service does not answer. It is never
// "unauthenticated", which would sign the user out.
func unknown(ctx context.Context, err error) error {
	if ctx.Err() == nil {
		slog.ErrorContext(ctx, "the OIDC service does not say who sent a request", "error", err)
	}
	return connect.NewError(connect.CodeUnavailable, errors.New("cannot check who you are right now, try again"))
}

// sender is who the credential names. A session has no time of issue: signing out
// everywhere deletes it.
type sender struct {
	user   string
	issued *time.Time
}

// find reads the credentials in the order of createLambdaContext in
// packages/trpc/src/lambda/context.ts.
func (i *Interceptor) find(ctx context.Context, headers http.Header) (sender, error) {
	// Like there, whoever shows a key is not taken for somebody else.
	if strings.TrimSpace(headers.Get("X-API-Key")) != "" {
		return sender{}, connect.NewError(connect.CodePermissionDenied, errors.New("API keys are not accepted here, use them with the other APIs of LobeHub"))
	}
	reason := "sign in to use this"
	if token := strings.TrimSpace(headers.Get("Oidc-Auth")); token != "" && len(token) <= maxCredential {
		claims, err := i.logins.Verify(ctx, token, login)
		if err == nil {
			seconds, _ := claims["iat"].(float64)
			issued := time.Unix(int64(seconds), 0)
			return sender{claims.String("sub"), &issued}, nil
		}
		if !errors.Is(err, verify.ErrInvalid) {
			return sender{}, unknown(ctx, err)
		}
		reason = err.Error()
	}
	if cookie := sessionCookie(headers); cookie != "" {
		answer, err := i.sessions.CheckSession(ctx, &oidcv1.CheckSessionRequest{Cookie: cookie})
		if err != nil {
			return sender{}, unknown(ctx, err)
		}
		if user := answer.GetUserId(); user != "" {
			return sender{user: user}, nil
		}
	}
	return sender{}, signIn(reason)
}

// sessionCookie leaves out every cookie that is about something else. The OIDC
// service knows the full name.
func sessionCookie(headers http.Header) string {
	var found []string
	for _, it := range (&http.Request{Header: headers}).Cookies() {
		if strings.HasSuffix(it.Name, ".session_token") {
			found = append(found, it.Name+"="+it.Value)
		}
	}
	if cookie := strings.Join(found, "; "); len(cookie) <= maxCredential {
		return cookie
	}
	return ""
}

func (i *Interceptor) authenticate(ctx context.Context, headers http.Header) (context.Context, error) {
	from, err := i.find(ctx, headers)
	if err != nil {
		return nil, err
	}
	who := Identity{UserID: from.user, WorkspaceID: strings.TrimSpace(headers.Get("X-Workspace-Id"))}
	account, err := i.queries.GetSender(ctx, db.GetSenderParams{UserID: who.UserID, WorkspaceID: who.WorkspaceID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	revoked := account.SessionsRevokedAt
	// A token has no fraction of a second, so one of the same second still counts.
	if err != nil || account.Banned || from.issued != nil && revoked != nil && from.issued.Unix() < revoked.Unix() {
		return nil, signIn("the user is no longer signed in")
	}
	// As tRPC does: an app can still have a workspace open that the user has left.
	if !account.IsMember {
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
