package provider

import (
	"slices"

	"github.com/lobehub/lobehub/go/oidc/clients"
)

var responseTypes = []string{"code id_token", "code", "id_token", "none"}

// discovery is the metadata of RFC 8414 and OpenID Connect Discovery.
//
// It differs from the one in Node in two entries that never worked there: the
// address for pushed authorization requests, which no route served, and the
// algorithm name "Ed25519", which clients also call "EdDSA".
func (r *request) discovery() error {
	issuer := r.issuer()
	base := r.base
	if r.entry.Forwarded {
		// The endpoints are where the issuer is.
		base = issuer
	}
	grants := []string{"implicit", clients.GrantAuthorizationCode, clients.GrantRefreshToken}
	if r.config.Flags.ClientCredentials {
		grants = append(grants, clients.GrantClientCredentials)
	}
	grants = append(grants, clients.GrantDeviceCode)
	signing := []string{"HS256"}
	for _, algorithm := range asymmetricAlgorithms {
		signing = append(signing, string(algorithm))
	}
	proofs := []string{}
	for _, algorithm := range proofAlgorithms {
		proofs = append(proofs, string(algorithm))
	}
	out := map[string]any{
		"authorization_endpoint":                           base + "/auth",
		"authorization_response_iss_parameter_supported":   true,
		"backchannel_logout_session_supported":             true,
		"backchannel_logout_supported":                     true,
		"claim_types_supported":                            []string{"normal"},
		"claims_parameter_supported":                       false,
		"claims_supported":                                 supportedClaims,
		"code_challenge_methods_supported":                 []string{"S256"},
		"device_authorization_endpoint":                    base + "/device/auth",
		"dpop_signing_alg_values_supported":                proofs,
		"end_session_endpoint":                             base + "/session/end",
		"grant_types_supported":                            grants,
		"id_token_signing_alg_values_supported":            []string{"RS256"},
		"introspection_endpoint":                           base + "/token/introspection",
		"issuer":                                           issuer,
		"jwks_uri":                                         base + "/jwks",
		"request_uri_parameter_supported":                  false,
		"response_modes_supported":                         []string{"form_post", "fragment", "query"},
		"response_types_supported":                         responseTypes,
		"revocation_endpoint":                              base + "/token/revocation",
		"scopes_supported":                                 r.scopes,
		"subject_types_supported":                          []string{"public"},
		"token_endpoint":                                   base + "/token",
		"token_endpoint_auth_methods_supported":            clientAuthMethods,
		"token_endpoint_auth_signing_alg_values_supported": signing,
		"userinfo_endpoint":                                base + "/me",
	}
	if r.config.Flags.Registration {
		out["registration_endpoint"] = base + "/reg"
	}
	if r.documents.enabled() {
		out["client_id_metadata_document_supported"] = true
	}
	if !r.entry.Forwarded {
		// Nobody is signed in on this domain, so nothing can happen silently.
		out["prompt_values_supported"] = slices.Clone([]string{"login", "consent"})
	}
	return r.json(200, out)
}

func (r *request) jwks() error {
	rules, err := r.rules.ForNewGrant(r.r.Context(), r.entry, nil)
	if err != nil {
		return err
	}
	return r.jsonAs("application/jwk-set+json; charset=utf-8", 200, rules.Keys.Public())
}
