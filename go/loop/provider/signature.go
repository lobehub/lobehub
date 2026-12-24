package provider

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Port of utils/signatureScope.ts. Opaque vendor state is stored with the
// fingerprint of the channel and model it came from, and only replayed there.

const (
	scopedSignature   = "lobe-scoped-state-v1:"
	fingerprintLength = 32
)

func fingerprint(parts ...any) string {
	digest := sha256.Sum256(js.Stringify(parts))
	return hex.EncodeToString(digest[:])[:fingerprintLength]
}

// signatureScope returns "" when the channel is unknown, which replays nothing.
func (c *conversion) signatureScope(kind, model, protocol string) string {
	if c.nested {
		return ""
	}
	apiType, router, channel := c.Route.APIType, c.Route.RouterID, c.Route.ChannelID
	switch {
	case router != "":
	case c.Route.Provider == "lobehub":
		router = c.Route.Provider
	default:
		// A runtime without a router is identified by its address and key.
		if protocol != "google_generate_content" {
			apiType = "openai"
		}
		if channel == "" && c.base != "" {
			channel = fingerprint("channel", c.base, js.Or(c.key, c.Route.APIKey))
		}
	}
	if channel == "" {
		return ""
	}
	return fingerprint("scope", kind, c.Route.Provider, model, apiType, protocol, router, channel)
}

func resolveSignature(value any, scope, kind string) string {
	if scope == "" {
		return ""
	}
	signature, ok := strings.CutPrefix(js.AsString(value), scopedSignature+kind+":"+scope+":")
	if !ok {
		return ""
	}
	return signature
}
