package provider

import (
	"net/url"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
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

	const other = "https://api.test/v2"
	got := resources(config, map[string]business.Resource{other: {Audience: other, Scope: "read"}})
	if got[mcp].Audience != mcp || got[other].Audience != other {
		t.Errorf("got %+v", got)
	}
}

func TestADeploymentCanMoveTheMCPEndpoint(t *testing.T) {
	const moved = "https://mcp.test/mcp"
	config := Config{Deployment: business.Deployment{AppURL: &url.URL{Scheme: "https", Host: "lobehub.test"}}}
	got := resources(config, map[string]business.Resource{moved: {Audience: moved, Scope: "mcp"}})
	if _, usual := got["https://lobehub.test/mcp"]; usual || got[moved].Audience != moved {
		t.Errorf("got %+v", got)
	}
}
