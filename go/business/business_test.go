package business_test

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/business"
)

func TestValidateNamesTheMissingSlot(t *testing.T) {
	if err := business.Default().Validate(); err != nil {
		t.Fatal(err)
	}
	slots := business.Default()
	slots.Greeting = nil
	if err := slots.Validate(); err == nil || !strings.Contains(err.Error(), "Greeting") {
		t.Fatalf("got %v", err)
	}
}
