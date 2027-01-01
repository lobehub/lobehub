package provider

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

// Error is an answer of the protocol. Every other error is a failure of the
// service, and the client only learns that it can try again.
type Error struct {
	Status      int
	Code        string
	Description string
	Scope       string
	// Detail is for the log. The client does not get it, because it can tell an
	// attacker how far a guess was right.
	Detail string
	// NoRedirect keeps the error on LobeHub's own page: the redirect URI cannot
	// be trusted.
	NoRedirect bool
	// AskAgain is set for an error that the user can correct on the page for the
	// code of a device. UserCode is what they typed there.
	AskAgain bool
	UserCode string
}

func (e *Error) Error() string {
	if e.Detail != "" {
		return e.Code + ": " + e.Detail
	}
	return e.Code + ": " + e.Description
}

func protocolError(code, description string) *Error {
	return &Error{Status: http.StatusBadRequest, Code: code, Description: description}
}

func invalidRequest(format string, args ...any) *Error {
	return protocolError("invalid_request", fmt.Sprintf(format, args...))
}

func invalidGrant(detail string) *Error {
	err := protocolError("invalid_grant", "grant request is invalid")
	err.Detail = detail
	return err
}

func invalidClient(detail string) *Error {
	return &Error{Status: http.StatusUnauthorized, Code: "invalid_client", Description: "client authentication failed", Detail: detail}
}

func invalidToken(detail string) *Error {
	return &Error{Status: http.StatusUnauthorized, Code: "invalid_token", Description: "invalid token provided", Detail: detail}
}

func invalidScope(description, scope string) *Error {
	err := protocolError("invalid_scope", description)
	err.Scope = scope
	return err
}

func invalidTarget(description string) *Error {
	if description == "" {
		description = "resource indicator is missing, or unknown"
	}
	return protocolError("invalid_target", description)
}

// answerOf returns what the client gets for an error.
func answerOf(err error) *Error {
	var answer *Error
	if errors.As(err, &answer) {
		return answer
	}
	if store.Unstorable(err) {
		return invalidRequest("a parameter has characters that are not allowed")
	}
	// Not "invalid_grant" or "server_error": clients sign the user out on the
	// former, and many do not retry on the latter.
	return &Error{
		Status:      http.StatusServiceUnavailable,
		Code:        "temporarily_unavailable",
		Description: "the service cannot answer right now, try again",
	}
}

func (e *Error) body() map[string]any {
	out := map[string]any{"error": e.Code}
	if e.Description != "" {
		out["error_description"] = e.Description
	}
	if e.Scope != "" {
		out["scope"] = e.Scope
	}
	return out
}

// list formats names like "a", "a and b" and "a, b, and c".
func list(names []string) string {
	quoted := make([]string, len(names))
	for i, name := range names {
		quoted[i] = "'" + name + "'"
	}
	switch len(quoted) {
	case 0, 1:
		return strings.Join(quoted, "")
	case 2:
		return quoted[0] + " and " + quoted[1]
	}
	last := len(quoted) - 1
	return strings.Join(quoted[:last], ", ") + ", and " + quoted[last]
}

func plural(word string, count int) string {
	if count == 1 {
		return word
	}
	return word + "s"
}
