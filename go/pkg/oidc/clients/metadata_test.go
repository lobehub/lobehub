package clients_test

import (
	"encoding/json"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
)

// The rules for registered apps are compared with Node (see
// registration.parity.test.ts). These are the ones for documents, which no
// open-source deployment loads.
func TestParseDocument(t *testing.T) {
	limits := clients.Limits{Scopes: []string{"openid"}, GrantTypes: []string{"authorization_code", "refresh_token"}, Document: true}
	for name, it := range map[string]struct {
		more, method, err string
	}{
		"defaults":           {method: "none"},
		"one method":         {more: `,"token_endpoint_auth_method":"private_key_jwt","jwks_uri":"https://app.test/keys"`, method: "private_key_jwt"},
		"best method":        {more: `,"token_endpoint_auth_methods_supported":["none","private_key_jwt"],"jwks_uri":"https://app.test/keys"`, method: "private_key_jwt"},
		"better method":      {more: `,"token_endpoint_auth_method":"none","token_endpoint_auth_methods_supported":["none","private_key_jwt"],"jwks_uri":"https://app.test/keys"`, method: "private_key_jwt"},
		"known method":       {more: `,"token_endpoint_auth_methods_supported":["new","none"]`, method: "none"},
		"unknown methods":    {more: `,"token_endpoint_auth_methods_supported":["new"]`, err: "token_endpoint_auth_methods_supported includes no supported values"},
		"other method":       {more: `,"token_endpoint_auth_method":"none","token_endpoint_auth_methods_supported":["private_key_jwt"]`, err: "token_endpoint_auth_methods_supported must include the value of provided token_endpoint_auth_method"},
		"no keys":            {more: `,"token_endpoint_auth_method":"private_key_jwt"`, err: "jwks or jwks_uri is mandatory for this client"},
		"unknown grant type": {more: `,"grant_types":["authorization_code","urn:other"]`, method: "none"},
		"no known grant":     {more: `,"grant_types":["urn:other"]`, err: "grant_types has no values supported by this authorization server"},
		"implicit":           {more: `,"grant_types":["implicit","authorization_code"],"redirect_uris":["http://app.test/"]`, method: "none"},
	} {
		t.Run(name, func(t *testing.T) {
			var given clients.Metadata
			text := `{"client_id":"https://app.test/client","redirect_uris":["https://app.test/callback"]` + it.more + `}`
			if err := json.Unmarshal([]byte(text), &given); err != nil {
				t.Fatal(err)
			}
			client, _, err := clients.Parse(given, limits)
			if err != nil || it.err != "" {
				if err == nil || err.Error() != it.err {
					t.Fatalf("got %v, want %q", err, it.err)
				}
				return
			}
			if client.AuthMethod != it.method || !client.Document {
				t.Errorf("unexpected client: %+v", client)
			}
		})
	}
}
