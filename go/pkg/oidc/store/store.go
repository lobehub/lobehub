// Package store keeps the state of the OIDC service in LobeHub's database.
package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/pkg/oidc/store/db"
)

// Kinds of tokens, as the rows name them.
const (
	AccessToken       = "AccessToken"
	ClientCredentials = "ClientCredentials"
	AuthorizationCode = "AuthorizationCode"
	RefreshToken      = "RefreshToken"
	DeviceCode        = "DeviceCode"
	// InitialAccessToken lets an app register itself.
	InitialAccessToken = "InitialAccessToken"
)

// refreshGrace is how long a refresh token can be used again. A client that
// lost the answer with the new token tries the old one once more.
const refreshGrace = 180 * time.Second

// Store reads and writes the rows. A row that is missing or no longer valid is
// nil without an error: an error always means that the database did not answer.
type Store struct {
	pool *pgxpool.Pool
	q    *db.Queries
}

func New(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool, q: db.New(pool)}
}

// Queries gives access to the queries that have no logic of their own.
func (s *Store) Queries() *db.Queries { return s.q }

// Transaction runs all queries of fn, or none.
func (s *Store) Transaction(ctx context.Context, fn func(q *db.Queries) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error { return fn(s.q.WithTx(tx)) })
}

func decode[T any](data []byte, expires time.Time, err error) (*T, error) {
	if Missing(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if time.Now().After(expires) {
		return nil, nil
	}
	out := new(T)
	if err := json.Unmarshal(data, out); err != nil {
		return nil, fmt.Errorf("decode a row: %w", err)
	}
	return out, nil
}

// Token returns a token that can still be used.
func (s *Store) Token(ctx context.Context, kind, id string) (*Token, error) {
	var (
		data     []byte
		expires  time.Time
		consumed *time.Time
		err      error
	)
	switch kind {
	case AccessToken, ClientCredentials, InitialAccessToken:
		var row db.OidcAccessToken
		row, err = s.q.GetAccessToken(ctx, id)
		data, expires, consumed = row.Data, row.ExpiresAt, row.ConsumedAt
	case AuthorizationCode:
		var row db.OidcAuthorizationCode
		row, err = s.q.GetAuthorizationCode(ctx, id)
		data, expires, consumed = row.Data, row.ExpiresAt, row.ConsumedAt
	case RefreshToken:
		var row db.OidcRefreshToken
		row, err = s.q.GetRefreshToken(ctx, id)
		data, expires, consumed = row.Data, row.ExpiresAt, row.ConsumedAt
		if consumed != nil && time.Since(*consumed) <= refreshGrace {
			consumed = nil
		}
	case DeviceCode:
		var row db.OidcDeviceCode
		row, err = s.q.GetDeviceCode(ctx, id)
		data, expires, consumed = row.Data, row.ExpiresAt, row.ConsumedAt
	default:
		return nil, fmt.Errorf("unknown kind of token: %s", kind)
	}
	if consumed != nil {
		return nil, err
	}
	token, err := decode[Token](data, expires, err)
	// Kinds share tables, and a token is only valid as what it is.
	if token != nil && token.Kind != kind {
		return nil, nil
	}
	return token, err
}

// DeviceCodeByUserCode returns the device code that the user typed in.
func (s *Store) DeviceCodeByUserCode(ctx context.Context, userCode string) (*Token, error) {
	row, err := s.q.GetDeviceCodeByUserCode(ctx, &userCode)
	if row.ConsumedAt != nil {
		return nil, err
	}
	return decode[Token](row.Data, row.ExpiresAt, err)
}

// SaveToken creates or replaces a token. signedIn is the user of the web app in
// this request, who owns a row that has no account of its own yet.
func (s *Store) SaveToken(ctx context.Context, t *Token, signedIn string) error {
	owner := t.AccountID
	if owner == "" {
		owner = signedIn
	}
	stored := *t
	if t.Kind == DeviceCode {
		// The account of a device code says that the user has approved it, so it
		// must not appear before that.
		owner = t.AccountID
	}
	stored.AccountID = owner
	data, err := json.Marshal(stored)
	if err != nil {
		return err
	}
	expires, grant := time.Unix(t.Expires, 0), optional(t.GrantID)
	switch t.Kind {
	case AccessToken, ClientCredentials:
		err = s.q.SaveAccessToken(ctx, db.SaveAccessTokenParams{
			ID: t.ID, Data: data, ExpiresAt: expires, UserID: owner, ClientID: t.ClientID, GrantID: grant,
		})
	case AuthorizationCode:
		err = s.q.SaveAuthorizationCode(ctx, db.SaveAuthorizationCodeParams{
			ID: t.ID, Data: data, ExpiresAt: expires, UserID: owner, ClientID: t.ClientID, GrantID: grant,
		})
	case RefreshToken:
		err = s.q.SaveRefreshToken(ctx, db.SaveRefreshTokenParams{
			ID: t.ID, Data: data, ExpiresAt: expires, UserID: owner, ClientID: t.ClientID, GrantID: grant,
		})
	case DeviceCode:
		var userCode *string
		if t.UserCode != nil {
			userCode = optional(*t.UserCode)
		}
		err = s.q.SaveDeviceCode(ctx, db.SaveDeviceCodeParams{
			ID: t.ID, Data: data, ExpiresAt: expires, UserID: optional(owner), ClientID: t.ClientID, GrantID: grant, UserCode: userCode,
		})
	default:
		err = fmt.Errorf("unknown kind of token: %s", t.Kind)
	}
	return err
}

// Rotate saves the next refresh token and starts the grace period of the old
// one, unless that has already begun. When it fails, the old one stays good. It
// returns false, and saves nothing, when the old one has been revoked meanwhile.
func (s *Store) Rotate(ctx context.Context, old string, next *Token) (rotated bool, err error) {
	err = s.Transaction(ctx, func(q *db.Queries) error {
		found, err := q.ConsumeRefreshToken(ctx, old)
		if rotated = found == 1; err != nil || !rotated {
			return err
		}
		return (&Store{q: q}).SaveToken(ctx, next, "")
	})
	return rotated && err == nil, err
}

// AnswerDeviceCode saves what the user has answered to a device code. It returns
// false, and saves nothing, when there is already an answer. Only the browser
// that has marked the code as in flight goes on with it, as resumed.
func (s *Store) AnswerDeviceCode(ctx context.Context, code *Token, resumed bool) (bool, error) {
	data, err := json.Marshal(code)
	if err != nil {
		return false, err
	}
	saved, err := s.q.AnswerDeviceCode(ctx, db.AnswerDeviceCodeParams{
		ID: code.ID, Data: data, UserID: optional(code.AccountID), GrantID: optional(code.GrantID),
		Resumed: resumed, Claim: code.Claim,
	})
	return saved == 1, err
}

// Redeem uses up an authorization or device code and saves the refresh token
// issued for it, if any. The code stays good when that fails. It returns false,
// and saves nothing, when another request has already used the code.
func (s *Store) Redeem(ctx context.Context, code, refresh *Token) (first bool, err error) {
	err = s.Transaction(ctx, func(q *db.Queries) error {
		var used int64
		var err error
		switch code.Kind {
		case AuthorizationCode:
			used, err = q.ConsumeAuthorizationCode(ctx, code.ID)
		case DeviceCode:
			used, err = q.ConsumeDeviceCode(ctx, code.ID)
		default:
			err = fmt.Errorf("not a code: %s", code.Kind)
		}
		if first = used == 1; err != nil || !first || refresh == nil {
			return err
		}
		return (&Store{q: q}).SaveToken(ctx, refresh, "")
	})
	return first && err == nil, err
}

// DeleteToken forgets a token.
func (s *Store) DeleteToken(ctx context.Context, kind, id string) error {
	switch kind {
	case AccessToken, ClientCredentials:
		return s.q.DeleteAccessToken(ctx, id)
	case AuthorizationCode:
		return s.q.DeleteAuthorizationCode(ctx, id)
	case RefreshToken:
		return s.q.DeleteRefreshToken(ctx, id)
	case DeviceCode:
		return s.q.DeleteDeviceCode(ctx, id)
	}
	return fmt.Errorf("unknown kind of token: %s", kind)
}

// DeleteTokensOfGrant ends every token of a grant. The grant itself stays.
func (s *Store) DeleteTokensOfGrant(ctx context.Context, grant string) error {
	return s.Transaction(ctx, func(q *db.Queries) error { return deleteTokensOfGrant(ctx, q, grant) })
}

func deleteTokensOfGrant(ctx context.Context, q *db.Queries, grant string) error {
	return errors.Join(
		q.DeleteAccessTokensOfGrant(ctx, &grant),
		q.DeleteAuthorizationCodesOfGrant(ctx, &grant),
		q.DeleteRefreshTokensOfGrant(ctx, &grant),
		q.DeleteDeviceCodesOfGrant(ctx, &grant),
	)
}

// RevokeGrant ends a grant and its tokens.
func (s *Store) RevokeGrant(ctx context.Context, grant string) error {
	return s.Transaction(ctx, func(q *db.Queries) error {
		return errors.Join(deleteTokensOfGrant(ctx, q, grant), q.DeleteGrant(ctx, grant))
	})
}

// RevokeUser ends everything an account has authorized or signed in to.
func (s *Store) RevokeUser(ctx context.Context, account string) error {
	return s.Transaction(ctx, func(q *db.Queries) error {
		return errors.Join(
			q.DeleteAccessTokensOfUser(ctx, account),
			q.DeleteAuthorizationCodesOfUser(ctx, account),
			q.DeleteRefreshTokensOfUser(ctx, account),
			q.DeleteDeviceCodesOfUser(ctx, &account),
			q.DeleteGrantsOfUser(ctx, account),
			q.DeleteSessionsOfUser(ctx, account),
		)
	})
}

// DeleteClient removes an app with everything issued to it.
func (s *Store) DeleteClient(ctx context.Context, id string) error {
	return s.Transaction(ctx, func(q *db.Queries) error {
		return errors.Join(
			q.DeleteGrantsOfClient(ctx, id),
			q.DeleteRefreshTokensOfClient(ctx, id),
			q.DeleteAccessTokensOfClient(ctx, id),
			q.DeleteDeviceCodesOfClient(ctx, id),
			q.DeleteConsentsOfClient(ctx, id),
			q.DeleteClient(ctx, id),
		)
	})
}

func (s *Store) Grant(ctx context.Context, id string) (*Grant, error) {
	row, err := s.q.GetGrant(ctx, id)
	if row.ConsumedAt != nil {
		return nil, err
	}
	return decode[Grant](row.Data, row.ExpiresAt, err)
}

// GrantsOfUser returns what an account has authorized, the newest first.
func (s *Store) GrantsOfUser(ctx context.Context, account string) ([]*Grant, error) {
	rows, err := s.q.ListGrantsOfUser(ctx, account)
	return grants(rows, err)
}

// HasGrant tells whether one of the grants of an account for a client fits. It
// starts with the newest, which nearly always decides. Every page costs a scan
// of all of them, so the next pages are larger.
func (s *Store) HasGrant(ctx context.Context, account, client string, fits func(*Grant) bool) (bool, error) {
	for skip, most := 0, 20; ; most = min(most*10, 2000) {
		rows, err := s.q.ListGrantsOfClient(ctx, db.ListGrantsOfClientParams{UserID: account, ClientID: client, Skip: int32(skip), Most: int32(most)})
		if err != nil || len(rows) == 0 {
			return false, err
		}
		page, err := grants(rows, nil)
		if err != nil || slices.ContainsFunc(page, fits) {
			return err == nil, err
		}
		skip += len(rows)
	}
}

func grants(rows []db.OidcGrant, err error) ([]*Grant, error) {
	if err != nil {
		return nil, err
	}
	var out []*Grant
	for _, row := range rows {
		grant, err := decode[Grant](row.Data, row.ExpiresAt, nil)
		if err != nil {
			return nil, err
		}
		if grant != nil && row.ConsumedAt == nil {
			out = append(out, grant)
		}
	}
	return out, nil
}

func (s *Store) SaveGrant(ctx context.Context, g *Grant) error {
	g.Clean()
	data, err := json.Marshal(g)
	if err != nil {
		return err
	}
	return s.q.SaveGrant(ctx, db.SaveGrantParams{
		ID: g.ID, Data: data, ExpiresAt: time.Unix(g.Expires, 0), UserID: g.AccountID, ClientID: g.ClientID,
	})
}

func (s *Store) Session(ctx context.Context, id string) (*Session, error) {
	row, err := s.q.GetSession(ctx, id)
	return decode[Session](row.Data, row.ExpiresAt, err)
}

// SessionByUID finds a session by the id that stays when its cookie changes.
func (s *Store) SessionByUID(ctx context.Context, uid string) (*Session, error) {
	row, err := s.q.GetSessionByUID(ctx, uid)
	return decode[Session](row.Data, row.ExpiresAt, err)
}

// SaveSession creates or changes a session. stored is the id that it has in the
// database, or "" for a new one. It returns false, and saves nothing, when the
// session has ended or got another id meanwhile. signedIn owns a session without
// an account, see SaveToken.
func (s *Store) SaveSession(ctx context.Context, it *Session, stored, signedIn string) (saved bool, err error) {
	row := *it
	if row.AccountID == "" {
		row.AccountID = signedIn
	}
	data, err := json.Marshal(row)
	if err != nil {
		return false, err
	}
	expires := time.Unix(it.Expires, 0)
	if stored == it.ID {
		updated, err := s.q.UpdateSession(ctx, db.UpdateSessionParams{ID: it.ID, Data: data, ExpiresAt: expires, UserID: row.AccountID})
		return updated == 1, err
	}
	err = s.Transaction(ctx, func(q *db.Queries) error {
		if stored != "" {
			if deleted, err := q.DeleteSession(ctx, stored); err != nil || deleted == 0 {
				return err
			}
		}
		saved = true
		return q.CreateSession(ctx, db.CreateSessionParams{ID: it.ID, Data: data, ExpiresAt: expires, UserID: row.AccountID})
	})
	return saved && err == nil, err
}

func (s *Store) DeleteSession(ctx context.Context, id string) error {
	_, err := s.q.DeleteSession(ctx, id)
	return err
}

func (s *Store) Interaction(ctx context.Context, id string) (*Interaction, error) {
	row, err := s.q.GetInteraction(ctx, id)
	return decode[Interaction](row.Data, row.ExpiresAt, err)
}

func interactionData(it *Interaction, signedIn string) ([]byte, error) {
	stored := *it
	if stored.AccountID == "" {
		stored.AccountID = signedIn
	}
	return json.Marshal(stored)
}

// SaveInteraction creates an interaction. signedIn owns one without an account,
// see SaveToken.
func (s *Store) SaveInteraction(ctx context.Context, it *Interaction, signedIn string) error {
	data, err := interactionData(it, signedIn)
	if err != nil {
		return err
	}
	return s.q.SaveInteraction(ctx, db.SaveInteractionParams{ID: it.ID, Data: data, ExpiresAt: time.Unix(it.Expires, 0)})
}

// UpdateInteraction changes an interaction, together with the grant that the
// user approves in it, if any. It returns false, and saves nothing, when
// TakeInteraction was faster.
func (s *Store) UpdateInteraction(ctx context.Context, it *Interaction, approved *Grant, signedIn string) (updated bool, err error) {
	data, err := interactionData(it, signedIn)
	if err != nil {
		return false, err
	}
	err = s.Transaction(ctx, func(q *db.Queries) error {
		rows, err := q.UpdateInteraction(ctx, db.UpdateInteractionParams{ID: it.ID, Data: data})
		if updated = rows == 1; err != nil || !updated || approved == nil {
			return err
		}
		return (&Store{q: q}).SaveGrant(ctx, approved)
	})
	return updated && err == nil, err
}

// TakeInteraction uses up an interaction. It returns false when that has
// happened before.
func (s *Store) TakeInteraction(ctx context.Context, id string) (bool, error) {
	deleted, err := s.q.DeleteInteraction(ctx, id)
	return deleted == 1, err
}

// registrationClient fills the client column of a token for a registration.
const registrationClient = "urn:lobehub:registration"

// HasRegistrationToken tells whether an app can register itself with a token.
func (s *Store) HasRegistrationToken(ctx context.Context, id string) (bool, error) {
	token, err := s.Token(ctx, InitialAccessToken, id)
	return token != nil, err
}

// RegistrationOwner is the user, and the workspace, that a new app belongs to.
type RegistrationOwner struct {
	UserID      string
	WorkspaceID string
}

type registrationToken struct {
	Meta
	// WorkspaceID is null for an app without a workspace.
	WorkspaceID *string  `json:"lobehubWorkspaceId"`
	Policies    []string `json:"policies"`
}

func (s *Store) SaveRegistrationToken(ctx context.Context, id string, owner RegistrationOwner, expires time.Time) error {
	data, err := json.Marshal(registrationToken{
		Meta:        Meta{ID: id, Kind: InitialAccessToken, IssuedAt: time.Now().Unix(), Expires: expires.Unix()},
		WorkspaceID: optional(owner.WorkspaceID),
		// Node applies the rules for registrations only to a token that names them.
		Policies: []string{"lobehub-owner"},
	})
	if err != nil {
		return err
	}
	return s.q.SaveAccessToken(ctx, db.SaveAccessTokenParams{
		ID: id, Data: data, ExpiresAt: expires, UserID: owner.UserID, ClientID: registrationClient,
	})
}

// Register uses up a token and saves the app for the owner that the token names.
// The token stays good when that fails. It returns false, and saves nothing,
// when the token has been used before.
func (s *Store) Register(ctx context.Context, token string, app db.CreateClientParams) (first bool, err error) {
	err = s.Transaction(ctx, func(q *db.Queries) error {
		row, err := q.TakeRegistrationToken(ctx, db.TakeRegistrationTokenParams{ID: token, ClientID: registrationClient})
		if Missing(err) {
			return nil
		}
		if err != nil {
			return err
		}
		var data registrationToken
		if err := json.Unmarshal(row.Data, &data); err != nil {
			return fmt.Errorf("decode a row: %w", err)
		}
		first, app.UserID, app.WorkspaceID = true, &row.UserID, data.WorkspaceID
		_, err = q.CreateClient(ctx, app)
		return err
	})
	return first && err == nil, err
}

// Client returns the row of a registered client, whatever its state.
func (s *Store) Client(ctx context.Context, id string) (*db.OidcClient, error) {
	row, err := s.q.GetClient(ctx, id)
	if Missing(err) {
		return nil, nil
	}
	return &row, err
}

// Missing tells whether a query found no row. There is none for a text that
// cannot be stored.
func Missing(err error) bool { return errors.Is(err, pgx.ErrNoRows) || Unstorable(err) }

// Unstorable tells whether PostgreSQL refused a text for its characters, such as
// NUL. Only a client sends those.
func Unstorable(err error) bool {
	var refused *pgconn.PgError
	// character_not_in_repertoire, and untranslatable_character from JSON.
	return errors.As(err, &refused) && (refused.Code == "22021" || refused.Code == "22P05")
}

// Registered tells whether a user or a program registered the client. The
// others are built in or are identified by a URL and have no row.
func Registered(client string) bool {
	return strings.HasPrefix(client, "lca_") || strings.HasPrefix(client, "lcd_")
}

func optional(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}
