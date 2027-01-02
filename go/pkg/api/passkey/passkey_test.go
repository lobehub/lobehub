package passkey_test

import (
	"testing"

	"google.golang.org/protobuf/proto"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/passkey"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

func TestOnlyThePasskeysOfTheUserAreListed(t *testing.T) {
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
	if _, err := database.Owner.Exec(t.Context(), `
		INSERT INTO users (id) VALUES ('ada'), ('bob'), ('eve');
		INSERT INTO passkey (id, "userId", "credentialID", "publicKey", name, "rpId", "createdAt") VALUES
			('1', 'ada', 'newer', 'public', 'Phone', 'example.com', '2027-01-02'),
			('2', 'ada', 'older', 'public', NULL, NULL, '2027-01-01'),
			('3', 'bob', 'theirs', 'public', 'Laptop', 'example.com', '2027-01-01');`); err != nil {
		t.Fatal(err)
	}
	service := passkey.New(database.Service(t))
	for user, want := range map[string]*apiv1.ListPasskeysResponse{
		"ada": {Passkeys: []*apiv1.Passkey{{Id: "older"}, {Id: "newer", Name: "Phone", RpId: "example.com"}}},
		"bob": {Passkeys: []*apiv1.Passkey{{Id: "theirs", Name: "Laptop", RpId: "example.com"}}},
		"eve": {},
	} {
		// Passkeys belong to the person, in every workspace.
		ctx := identity.With(t.Context(), identity.Identity{UserID: user, WorkspaceID: "team"})
		got, err := service.ListPasskeys(ctx, &apiv1.ListPasskeysRequest{})
		if err != nil {
			t.Fatal(err)
		}
		if !proto.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", user, got, want)
		}
	}
}
