package provider

import (
	"net/url"
	"testing"

	"github.com/lobehub/lobehub/go/business"
)

func TestTheMCPEndpointIsAResourceOfEveryDeployment(t *testing.T) {
	app, err := url.Parse("https://LobeHub.test:443/")
	if err != nil {
		t.Fatal(err)
	}
	config := Config{Deployment: business.Deployment{AppURL: app}}
	const mcp = "https://lobehub.test/mcp"

	if it := resources(config, nil)[mcp]; it.Audience != mcp || it.Scope != "mcp" {
		t.Errorf("got %+v", it)
	}

	const other = "https://mcp.test/mcp"
	got := resources(config, map[string]business.Resource{
		mcp:   {Audience: mcp, Scope: "changed"},
		other: {Audience: other, Scope: "mcp"},
	})
	if len(got) != 2 || got[mcp].Scope != "changed" || got[other].Audience != other {
		t.Errorf("got %+v", got)
	}
}
