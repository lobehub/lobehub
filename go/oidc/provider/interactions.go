package provider

import (
	"context"
	"errors"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
	"github.com/lobehub/lobehub/go/oidc/store"
)

// ErrNotFound is returned for something that does not exist, is no longer
// valid, or belongs to someone else.
var ErrNotFound = errors.New("not found")

// Reference names an interaction by the cookie of the browser that started it,
// or by its id. The id is only enough for one that started on the service's own
// domain: that domain checks its cookie when the browser comes back.
type Reference struct {
	Value     string
	Signature string
	UID       string
}

// DirectURL is where the endpoints are on the service's own domain, or "".
func (p *Provider) DirectURL() string {
	if p.config.Deployment.PublicURL == nil {
		return ""
	}
	return clients.Origin(p.config.Deployment.PublicURL)
}

// Interaction returns what the user is asked.
func (p *Provider) Interaction(ctx context.Context, ref Reference) (*store.Interaction, error) {
	id := ref.UID
	if ref.Value != "" {
		if !p.config.Cookies.Verify(interactionCookie, ref.Value, ref.Signature) {
			return nil, ErrNotFound
		}
		id = ref.Value
	}
	it, err := p.store.Interaction(ctx, id)
	if err != nil {
		return nil, err
	}
	if it == nil || ref.Value == "" && !it.Direct {
		return nil, ErrNotFound
	}
	if it.Session != nil && it.Session.UID != "" {
		session, err := p.store.SessionByUID(ctx, it.Session.UID)
		if err != nil {
			return nil, err
		}
		if session == nil || session.AccountID != it.Session.AccountID {
			return nil, ErrNotFound
		}
	}
	return it, nil
}

// answerParam carries the secret of an answer.
const answerParam = "answer"

// Answer records what the user answered, and returns where the browser goes on.
// approved is the grant from Approve when the user consents, and nil otherwise.
// account is the user of the web app.
//
// On the service's own domain a cookie tells which browser started the
// authorization, but not that the same one answered: somebody could start one,
// have another user open the link, and go on with the answer. So the answer is
// only good together with a secret that the answering browser takes along. It
// is the same whenever an account answers, because a browser can send its answer
// twice and then goes on with either.
func (p *Provider) Answer(ctx context.Context, it *store.Interaction, result store.Result, approved *store.Grant, account string) (string, error) {
	if approved != nil {
		result.Consent = &store.ConsentResult{GrantID: approved.ID}
	}
	if result.Login != nil && result.Login.Time == 0 {
		// A later answer repeats this one, and the user signs in only once.
		login := *result.Login
		login.Time = now()
		result.Login = &login
	}
	if last := it.LastSubmission; last != nil && result.Error == "" {
		if result.Login == nil {
			result.Login = last.Login
		}
		if result.Consent == nil {
			result.Consent = last.Consent
		}
	}
	it.Result = &result
	next := it.ReturnTo
	if it.Direct {
		it.Secret = p.config.Cookies.Sign(answerParam, it.ID+"/"+account)
		next += "?" + encode([]pair{{answerParam, it.Secret}})
	}
	updated, err := p.store.UpdateInteraction(ctx, it, approved, account)
	if err == nil && !updated {
		err = ErrNotFound
	}
	return next, err
}

// Approve returns a grant for everything that an interaction asks an account
// for. Answer saves it.
func (p *Provider) Approve(ctx context.Context, it *store.Interaction, account string) (*store.Grant, error) {
	id := Params(it.Params).get("client_id")
	grant, err := p.reusable(ctx, it.GrantID, account, id)
	if err != nil {
		return nil, err
	}
	if grant == nil {
		entry, err := p.interactionEntry(ctx, it)
		if err != nil {
			return nil, err
		}
		if grant, err = p.createGrant(ctx, entry, id, account); err != nil {
			return nil, err
		}
		// A browser can send its answer twice. A second grant would stay behind
		// when the user revokes the first one.
		grant.ID = hash("grant/" + it.ID + "/" + account)
	} else if grant.Issuer == "" {
		rules, err := p.rules.ForRefresh(ctx, grant)
		if err != nil {
			return nil, err
		}
		grant.Issuer = rules.Issuer
	}
	details := Params(it.Prompt.Details)
	grant.AddScope(details.list("missingOIDCScope")...)
	if grant.OpenID.Claims == nil {
		grant.OpenID.Claims = []string{}
	}
	resources, _ := it.Prompt.Details["missingResourceScopes"].(map[string]any)
	for resource := range resources {
		grant.AddResourceScope(resource, Params(resources).list(resource)...)
	}
	return grant, nil
}

// reusable returns the grant of an earlier step. The grant of another account
// or client stays as it is, because their tokens depend on it.
func (p *Provider) reusable(ctx context.Context, id, account, client string) (*store.Grant, error) {
	if id == "" {
		return nil, nil
	}
	grant, err := p.store.Grant(ctx, id)
	if err != nil || grant == nil || grant.AccountID != account || grant.ClientID != client {
		return nil, err
	}
	return grant, nil
}

// createGrant returns a new grant that allows nothing yet.
func (p *Provider) createGrant(ctx context.Context, entry business.Entry, clientID, account string) (*store.Grant, error) {
	client, err := p.Client(ctx, clientID)
	if err != nil {
		return nil, err
	}
	if client == nil {
		return nil, ErrNotFound
	}
	rules, err := p.rules.ForNewGrant(ctx, entry, client)
	if err != nil {
		return nil, err
	}
	return &store.Grant{
		Meta: meta("Grant", newID(), grantTTL), AccountID: account, ClientID: clientID, Issuer: rules.Issuer,
	}, nil
}

// Description is what the pages show about a client.
type Description struct {
	ID        string
	Name      string
	LogoURI   string
	PolicyURI string
	BuiltIn   bool
	// Owner is the account that registered the client.
	Owner string
}

// Describe returns ErrNotFound for an unknown client. A registered one that
// cannot be used right now still has a name.
func (p *Provider) Describe(ctx context.Context, id string) (*Description, error) {
	out := &Description{ID: id}
	client, err := p.Client(ctx, id)
	if err != nil {
		return nil, err
	}
	if client != nil {
		out.Name, out.LogoURI, out.PolicyURI, out.BuiltIn = client.Name, client.LogoURI, client.PolicyURI, client.BuiltIn
		if client.Document && !p.documents.rules.Knows(id) {
			// It could be the logo of someone else.
			out.LogoURI = ""
		}
	}
	if out.BuiltIn {
		return out, nil
	}
	row, err := p.store.Client(ctx, id)
	switch {
	case err != nil:
		return nil, err
	case row == nil && client == nil:
		return nil, ErrNotFound
	case row == nil:
		return out, nil
	}
	if out.Name == "" {
		out.Name = row.Name
	}
	if out.PolicyURI == "" && row.PolicyUri != nil {
		out.PolicyURI = *row.PolicyUri
	}
	if row.UserID != nil {
		out.Owner = *row.UserID
	}
	return out, nil
}

const pairingScopes = "openid profile email offline_access"

// PairingCode creates a device code that the account has already approved, with
// the same grant that the pages would create.
func (p *Provider) PairingCode(ctx context.Context, account string) (*store.Token, error) {
	grant, err := p.createGrant(ctx, business.Entry{Forwarded: true}, cliClientID, account)
	if err != nil {
		return nil, err
	}
	grant.OpenID = &store.OpenIDGrant{Scope: pairingScopes}
	if err := p.store.SaveGrant(ctx, grant); err != nil {
		return nil, err
	}
	code := &store.Token{
		Meta:       meta(store.DeviceCode, newID(), shortTTL),
		AccountID:  account,
		AuthTime:   now(),
		ClientID:   cliClientID,
		DeviceInfo: []byte("{}"),
		GrantID:    grant.ID,
		Params:     map[string]any{"client_id": cliClientID, "resource": APIAudience, "scope": pairingScopes},
		Resource:   store.Resource{APIAudience},
		Scope:      pointer(pairingScopes),
		// Nobody can type it in.
		UserCode: pointer(""),
	}
	return code, p.store.SaveToken(ctx, code, account)
}

// CodeResource returns the target of an authorization code, or "".
func (p *Provider) CodeResource(ctx context.Context, id string) (string, error) {
	code, err := p.store.Token(ctx, store.AuthorizationCode, id)
	if err != nil || code == nil || len(code.Resource) != 1 {
		return "", err
	}
	if code.ExpiresWithSession {
		if alive, err := p.sessionAlive(ctx, code); err != nil || !alive {
			return "", err
		}
	}
	return code.Resource[0], nil
}

// ClearSession ends the session of a browser. With unless set, the session of
// that account stays, and so does one without an account: it can hold a form
// that the user goes on with after signing in. worthless tells that the browser
// should forget the cookie.
func (p *Provider) ClearSession(ctx context.Context, value, signature, unless string) (cleared, worthless bool, err error) {
	if value == "" {
		return false, false, nil
	}
	if !p.config.Cookies.Verify(sessionCookie, value, signature) {
		return false, true, nil
	}
	if unless != "" {
		session, err := p.store.Session(ctx, value)
		if err != nil {
			return false, false, err
		}
		if session == nil {
			return false, true, nil
		}
		if session.AccountID == unless || session.AccountID == "" {
			return false, false, nil
		}
	}
	if err := p.store.DeleteSession(ctx, value); err != nil {
		return false, false, err
	}
	return true, true, nil
}
