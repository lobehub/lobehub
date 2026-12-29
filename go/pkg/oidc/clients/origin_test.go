package clients_test

import (
	"net/url"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
)

func TestOriginIsWhatBrowsersSend(t *testing.T) {
	for address, want := range map[string]string{
		"https://App.Example.com:443/callback": "https://app.example.com",
		"http://localhost:3210/a":              "http://localhost:3210",
		"http://[::1]:80/a":                    "http://[::1]",
		"https://bücher.example/callback":      "https://xn--bcher-kva.example",
		"https://例子.测试:8443":                   "https://xn--fsqu00a.xn--0zwm56d:8443",
		"https://BÜCHER.example":               "https://xn--bcher-kva.example",
		"com.lobehub.app://auth/callback":      "null",
	} {
		u, err := url.Parse(address)
		if err != nil {
			t.Fatal(err)
		}
		if got := clients.Origin(u); got != want {
			t.Errorf("%s: got %s, want %s", address, got, want)
		}
	}
}
