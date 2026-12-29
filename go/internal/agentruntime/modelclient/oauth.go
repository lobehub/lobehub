package modelclient

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Port of services/oauthDeviceFlow/refresh.ts. A refresh token works once, so
// a renewal holds the row that stores it. TypeScript does not lock the row,
// but its write waits for the lock.

// Vaults stores the key vaults of the providers people connected. *store.Store
// is the real one.
type Vaults interface {
	ProviderVault(ctx context.Context, row string) (string, error)
	ChangeProviderVault(ctx context.Context, row string, change func(vault string) (string, error)) error
}

// grants are the vendors whose tokens rotate, by api type.
var grants = map[string]struct{ client, endpoint string }{
	"chatgpt":   {"app_EMoamEEZ73f0CkXaXp7hrann", "https://auth.openai.com/oauth/token"},
	"supergrok": {"b1a00492-073a-47ea-816f-4c329264a828", "https://auth.x.ai/oauth2/token"},
}

const (
	// renewAhead keeps a request from leaving with a token that expires on the way.
	renewAhead = 120 * time.Second
	// renewTime is how long a renewal may hold the row.
	renewTime = 30 * time.Second
	// otherTime is how long another server may take to store the token it got.
	otherTime = 250 * time.Millisecond
	otherLook = 8
)

// errSpent is a refresh token the vendor took already.
var errSpent = errors.New("the refresh token was used before")

var errDisconnected = &modelruntime.RefusedError{Type: "InvalidProviderAPIKey", Message: "InvalidProviderAPIKey"}

// rotating is what a request needs of such a vault.
type rotating struct{ access, account string }

func rotatingOf(fields *js.Object) rotating {
	return rotating{js.AsString(fields.Get("oauthAccessToken")), js.AsString(fields.Get("oauthAccountId"))}
}

// connected returns an access token of a provider with rotating tokens.
func (u *Upstream) connected(ctx context.Context, ch *channel, row string) (rotating, error) {
	fields, err := u.providerVault(ctx, row)
	if err != nil {
		return rotating{}, err
	}
	tokens := rotatingOf(fields)
	if tokens.access == "" {
		return rotating{}, errDisconnected
	}
	if js.AsString(fields.Get("oauthRefreshToken")) == "" || !u.expiring(fields) {
		return tokens, nil
	}
	// One turn at a time asks the database, so that a crowd does not take all its
	// connections while the first renews. A stop must not interrupt a renewal: the
	// vendor would have used up the old token and nobody would know the new one.
	turn := u.renewals.getOr(row, func() *sync.Mutex { return &sync.Mutex{} })
	turn.Lock()
	defer turn.Unlock()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*renewTime)
	defer cancel()
	for try := range 2 {
		tokens, used, err := u.renew(ctx, ch, row)
		if !errors.Is(err, errSpent) {
			return tokens, err
		}
		// Another server may have been first. Its tokens are written once this
		// transaction let go of the row.
		if try > 0 || !u.replaced(ctx, row, used) {
			break
		}
	}
	message := fmt.Sprintf("OAuth refresh token for provider %q is no longer valid, please re-connect", ch.name)
	return rotating{}, &modelruntime.Failure{Type: "InvalidProviderAPIKey", Message: message, Detail: js.Obj(
		"error", js.Obj("message", message), "errorType", "InvalidProviderAPIKey",
	)}
}

// renew gets new tokens unless the row has some by now. used is the refresh
// token it took.
func (u *Upstream) renew(ctx context.Context, ch *channel, row string) (tokens rotating, used string, err error) {
	var next string
	err = u.Vaults.ChangeProviderVault(ctx, row, func(sealed string) (string, error) {
		fields, err := u.vault.open(sealed)
		if err != nil {
			return "", errDisconnected
		}
		used = js.AsString(fields.Get("oauthRefreshToken"))
		if !u.expiring(fields) {
			tokens = rotatingOf(fields)
			return "", nil
		}
		if used == "" {
			return "", errSpent
		}
		renewed, err := u.trade(ctx, ch, used)
		if err != nil {
			return "", err
		}
		fields = fields.Clone().Assign(renewed)
		tokens, next = rotatingOf(fields), u.vault.seal(fields)
		return next, nil
	})
	if err != nil && next != "" {
		// The new pair exists only here.
		if err := u.keep(ctx, row, used, next); err != nil {
			u.Log.Error("renewed tokens were not stored", "provider", ch.name, "error", err)
		}
		return tokens, used, nil
	}
	return tokens, used, err
}

// keep tries again to store renewed tokens, unless somebody replaced the old ones.
func (u *Upstream) keep(ctx context.Context, row, used, next string) (err error) {
	for wait := 100 * time.Millisecond; wait < 5*time.Second; wait *= 4 {
		if err = u.sleep(ctx, wait); err != nil {
			return err
		}
		err = u.Vaults.ChangeProviderVault(ctx, row, func(sealed string) (string, error) {
			if fields, err := u.vault.open(sealed); err != nil || js.AsString(fields.Get("oauthRefreshToken")) != used {
				return "", err
			}
			return next, nil
		})
		if err == nil || errors.Is(err, store.ErrGone) {
			return err
		}
	}
	return err
}

// replaced waits a moment for another refresh token than the one used.
func (u *Upstream) replaced(ctx context.Context, row, used string) bool {
	for range otherLook {
		fields, err := u.providerVault(ctx, row)
		if err != nil {
			return false
		}
		if token := js.AsString(fields.Get("oauthRefreshToken")); token != "" && token != used {
			return true
		}
		if u.sleep(ctx, otherTime) != nil {
			return false
		}
	}
	return false
}

func (u *Upstream) providerVault(ctx context.Context, row string) (*js.Object, error) {
	if u.Vaults == nil {
		return nil, misfit("this server cannot read connected providers")
	}
	sealed, err := u.Vaults.ProviderVault(ctx, row)
	if errors.Is(err, store.ErrGone) || err == nil && sealed == "" {
		return js.Obj(), nil // disconnected
	}
	if err != nil {
		return nil, err
	}
	fields, err := u.vault.open(sealed)
	if err != nil {
		u.Log.Error("a provider credential was not used", "error", err)
		return js.Obj(), nil
	}
	return fields, nil
}

func (u *Upstream) expiring(fields *js.Object) bool {
	at := []time.Time{millis(fields.Get("oauthTokenExpiresAt")), jwtExpiry(js.AsString(fields.Get("oauthAccessToken")))}
	if at[0].IsZero() && at[1].IsZero() {
		return true
	}
	limit := u.Now().Add(renewAhead)
	return !at[0].IsZero() && !at[0].After(limit) || !at[1].IsZero() && !at[1].After(limit)
}

// jwtExpiry reads when a token expires. Nothing is trusted because of it.
func jwtExpiry(token string) time.Time {
	parts := strings.Split(token, ".")
	if len(parts) < 2 {
		return time.Time{}
	}
	text, err := base64.RawStdEncoding.DecodeString(plainBase64.Replace(parts[1]))
	if err != nil {
		return time.Time{}
	}
	claims, _ := js.Parse(string(text))
	seconds, _ := js.AsObject(claims).Get("exp").(float64)
	return millis(seconds * 1000)
}

// trade gives a refresh token for a new pair, as fields of the vault.
func (u *Upstream) trade(ctx context.Context, ch *channel, refresh string) (*js.Object, error) {
	ctx, cancel := context.WithTimeout(ctx, renewTime)
	defer cancel()
	grant, known := grants[ch.call.Route.APIType]
	if !known {
		return nil, misfit("tokens of %s cannot be renewed", ch.call.Route.APIType)
	}
	status, answer, err := u.postForm(ctx, grant.endpoint, url.Values{
		"client_id": {grant.client}, "grant_type": {"refresh_token"}, "refresh_token": {refresh},
	})
	if err != nil {
		return nil, &modelruntime.Failure{Name: "TypeError", Message: "fetch failed", Detail: js.Obj()}
	}
	if reason := js.AsString(answer.Get("error")); status < 200 || status > 299 || js.Truthy(answer.Get("error")) {
		if reason == "invalid_grant" {
			return nil, errSpent
		}
		return nil, &modelruntime.Failure{Name: "OAuthRefreshError", Detail: js.Obj("status", float64(status)), Message: js.Trim(
			fmt.Sprintf("Failed to refresh access token: %d %s %s", status, reason, js.AsString(answer.Get("error_description"))),
		)}
	}
	access := js.AsString(answer.Get("access_token"))
	if access == "" {
		return nil, &modelruntime.Failure{Name: "Error", Message: "Unexpected response from token endpoint", Detail: js.Obj()}
	}
	expires := jwtExpiry(access)
	if seconds, _ := answer.Get("expires_in").(float64); seconds > 0 {
		expires = u.Now().Add(time.Duration(seconds) * time.Second)
	} else if expires.IsZero() {
		expires = u.Now().Add(time.Hour)
	}
	next := js.Obj("oauthAccessToken", access, "oauthTokenExpiresAt", js.ToString(float64(expires.UnixMilli())))
	if rotated := js.AsString(answer.Get("refresh_token")); rotated != "" {
		next.Set("oauthRefreshToken", rotated)
	}
	return next, nil
}
