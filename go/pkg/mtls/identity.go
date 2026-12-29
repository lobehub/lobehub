package mtls

import (
	"crypto/x509"
	"errors"
	"regexp"
)

// Identity is what a certificate says about its owner, in its only URI:
// spiffe://<environment>.lobehub.internal/<service>.
type Identity struct {
	// Environment is "production" or "staging". Services of different ones do not
	// accept each other, although one CA signs for both.
	Environment string
	// Service is the name that an access.Table uses.
	Service string
}

var identityPattern = regexp.MustCompile(`^spiffe://([a-z][a-z0-9-]*)\.lobehub\.internal/([a-z][a-z0-9-]{0,30})$`)

func identityOf(certificate *x509.Certificate) (Identity, error) {
	if len(certificate.URIs) != 1 {
		return Identity{}, errors.New("the certificate does not have exactly one URI")
	}
	parts := identityPattern.FindStringSubmatch(certificate.URIs[0].String())
	if parts == nil {
		return Identity{}, errors.New("the URI of the certificate does not name a service of LobeHub")
	}
	return Identity{Environment: parts[1], Service: parts[2]}, nil
}
