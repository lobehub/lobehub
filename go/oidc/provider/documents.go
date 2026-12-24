package provider

import (
	"context"
	"strings"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
)

// documents loads clients that are identified by the URL of their metadata.
type documents struct {
	rules business.Documents
}

func newDocuments(rules business.Documents) *documents { return &documents{rules: rules} }

func (d *documents) enabled() bool { return d.rules.Enabled() }

func isDocumentID(id string) bool { return strings.HasPrefix(id, "https://") }

func (d *documents) client(context.Context, string) (*clients.Client, error) { return nil, nil }

func (d *documents) keysOf(context.Context, *clients.Client) (jose.JSONWebKeySet, error) {
	return jose.JSONWebKeySet{}, nil
}
