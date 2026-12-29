// Package bridge is how this server introduces itself to a gateway.
package bridge

import (
	"errors"
	"net/http"
	"strings"
)

// Env holds the secret, which LobeHub Server reads under the same name.
const Env = "GATEWAY_REQUEST_SECRET"

const header = "X-Lobe-Gateway-Secret"

// Headers are what every request to a gateway carries. A proxy in front of the
// gateways can match on the secret to exempt this server from the rules for
// outside clients. It does not authenticate: gateways check the service token
// and ignore the secret. There is no token for one that gets a certificate.
func Headers(serviceToken, secret string) http.Header {
	h := http.Header{}
	if serviceToken != "" {
		h.Set("Authorization", "Bearer "+serviceToken)
	}
	if secret != "" {
		h.Set(header, secret)
	}
	return h
}

// Secret reads the setting. Its error does not quote the value.
func Secret(raw string) (string, error) {
	secret := strings.TrimSpace(raw)
	if strings.ContainsFunc(secret, func(r rune) bool { return r < '!' || r > '~' }) {
		return "", errors.New(Env + " must be printable ASCII without spaces or line breaks")
	}
	return secret, nil
}
