package business_test

import (
	"net/url"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/business"
)

func TestValidateNamesTheMissingSlot(t *testing.T) {
	if err := business.Default().Validate(); err != nil {
		t.Fatal(err)
	}
	slots := business.Default()
	slots.Rules = nil
	if err := slots.Validate(); err == nil || !strings.Contains(err.Error(), "Rules") {
		t.Fatalf("got %v", err)
	}
}

// Browsers name a host in lower case and without the usual port.
func TestTheOldAddressDescribesTheOldIssuer(t *testing.T) {
	parse := func(raw string) *url.URL {
		out, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	rules, err := business.Default().Rules(business.Deployment{
		AppURL: parse("https://App.Example.com:443"), IssuerOrigin: parse("https://lobehub.example"),
	})
	if err != nil {
		t.Fatal(err)
	}
	for host, want := range map[string]string{
		"app.example.com": "https://app.example.com/oidc", "lobehub.example": "https://lobehub.example/oidc",
	} {
		got, err := rules.ForNewGrant(t.Context(), business.Entry{Forwarded: true, Host: host}, nil)
		if err != nil || got.Issuer != want {
			t.Errorf("%s: got %q, %v", host, got.Issuer, err)
		}
	}
}
