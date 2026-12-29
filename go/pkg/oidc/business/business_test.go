package business_test

import (
	"net/url"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
)

func TestValidateNamesTheMissingSlot(t *testing.T) {
	if err := business.Default().Validate(); err != nil {
		t.Fatal(err)
	}
	slots := business.Default()
	if slots.Pages != nil {
		t.Fatal("the pages of the open-source program are at AppURL")
	}
	slots.Rules = nil
	if err := slots.Validate(); err == nil || !strings.Contains(err.Error(), "Rules") {
		t.Fatalf("got %v", err)
	}
}

// Clients compare the issuer as text, so it is in the form that browsers use:
// lower case and without the usual port.
func TestTheEntryDecidesTheIssuer(t *testing.T) {
	parse := func(raw string) *url.URL {
		out, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	rules, err := business.Default().Rules(business.Deployment{
		AppURL: parse("https://App.Example.com:443"), PublicURL: parse("https://OIDC.example.com"),
	})
	if err != nil {
		t.Fatal(err)
	}
	for want, entry := range map[string]business.Entry{
		"https://app.example.com/oidc": {Forwarded: true, Host: "another.example.com"},
		"https://oidc.example.com":     {Host: "oidc.example.com"},
	} {
		got, err := rules.ForNewGrant(t.Context(), entry, nil)
		if err != nil || got.Issuer != want {
			t.Errorf("%s: got %q, %v", want, got.Issuer, err)
		}
	}
}
