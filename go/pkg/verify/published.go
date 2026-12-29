package verify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"

	"github.com/go-jose/go-jose/v4"
)

// maxPublished is far more than the keys of any issuer.
const maxPublished = 1 << 20

// PublishedKeys loads the keys that an issuer shows everyone. A LobeHub Server
// without the OIDC service signs with these, and shows them at "/oidc/jwks".
func PublishedKeys(client *http.Client, address string) (Fetch, error) {
	at, err := url.Parse(address)
	if err != nil || at.Hostname() == "" || at.User != nil || at.Fragment != "" || at.Scheme != "http" && at.Scheme != "https" {
		return nil, errors.New("the address of the public keys is not an HTTP(S) URL")
	}
	direct := *client
	// Who can redirect decides which keys are good.
	direct.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return func(ctx context.Context) (set jose.JSONWebKeySet, err error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, at.String(), nil)
		if err != nil {
			return set, err
		}
		res, err := direct.Do(req)
		if err != nil {
			return set, err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return set, fmt.Errorf("the issuer answered with status %d", res.StatusCode)
		}
		raw, err := io.ReadAll(io.LimitReader(res.Body, maxPublished))
		if err != nil {
			return set, err
		}
		if json.Unmarshal(raw, &set) != nil || len(set.Keys) == 0 {
			return set, errors.New("the issuer shows no keys")
		}
		return set, nil
	}, nil
}

// Load gets the keys ahead of the first token. The next token tries again after
// a failure, so a service may start without them.
func (v *Verifier) Load(ctx context.Context) error {
	_, err := v.keys(ctx, "")
	return err
}

// Decode puts the claims into a struct.
func (c Claims) Decode(into any) error {
	raw, err := json.Marshal(c)
	if err == nil {
		err = json.Unmarshal(raw, into)
	}
	if err != nil {
		return invalid("a claim is of another kind")
	}
	return nil
}
