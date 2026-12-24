package server

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/business"
)

// The driver hides the password in its errors only when it can find it.
func TestAWrongDatabaseAddressIsNotRepeated(t *testing.T) {
	const password = "do-not-repeat"
	t.Setenv("OIDC_DATABASE_URL", "postgres://user:"+password)
	t.Setenv("OIDC_SERVICE_TOKENS", "server="+strings.Repeat("a", 32))
	if err := run(t.Context(), business.Default()); err == nil || strings.Contains(err.Error(), password) {
		t.Errorf("got %v", err)
	}
}
