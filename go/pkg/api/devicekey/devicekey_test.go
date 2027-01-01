package devicekey

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"connectrpc.com/connect"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

// The cases are those of packages/device-key, which signs.
func TestSignaturesAsInTypeScript(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/device-key/src/bothLanguages/signatures.json")
	if err != nil {
		t.Fatal(err)
	}
	var shared struct {
		Context, PublicKey string
		Cases              []struct {
			Name, Challenge, Signature string
			Valid                      bool
		}
	}
	if err := json.Unmarshal(raw, &shared); err != nil {
		t.Fatal(err)
	}
	if shared.Context != registering || len(shared.Cases) == 0 {
		t.Fatalf("the file is for %q and has %d cases", shared.Context, len(shared.Cases))
	}
	key, err := parsePublicKey(shared.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range shared.Cases {
		challenge, err := encoding.DecodeString(it.Challenge)
		if err != nil {
			t.Fatal(err)
		}
		if got := signed(key, registering, challenge, it.Signature); got != it.Valid {
			t.Errorf("%s: got %v", it.Name, got)
		}
	}
}

type device struct {
	private *ecdsa.PrivateKey
	public  string
}

func newDevice(t *testing.T) device {
	t.Helper()
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	point, err := private.PublicKey.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	return device{private, encoding.EncodeToString(point)}
}

// request is a good one for the challenge.
func (d device) request(t *testing.T, challenge string) *apiv1.RegisterDeviceKeyRequest {
	t.Helper()
	payload, err := encoding.DecodeString(challenge)
	if err != nil {
		t.Fatal(err)
	}
	r, s, err := ecdsa.Sign(rand.Reader, d.private, digest(registering, payload))
	if err != nil {
		t.Fatal(err)
	}
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return &apiv1.RegisterDeviceKeyRequest{
		Challenge: challenge, PublicKey: d.public, Signature: encoding.EncodeToString(signature),
		Name: "Laptop", Platform: "linux", Level: "system", DegradedReason: "linux",
	}
}

func as(t *testing.T, user string) context.Context {
	return identity.With(t.Context(), identity.Identity{UserID: user})
}

func open(t *testing.T) (*Service, testdb.DB) {
	t.Helper()
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
	if _, err := database.Owner.Exec(t.Context(), `INSERT INTO users (id) VALUES ('ada'), ('bob')`); err != nil {
		t.Fatal(err)
	}
	return New(database.Service(t)), database
}

func challengeFor(t *testing.T, s *Service, user string) string {
	t.Helper()
	answer, err := s.CreateDeviceKeyChallenge(as(t, user), nil)
	if err != nil {
		t.Fatal(err)
	}
	return answer.Challenge
}

func keysOf(t *testing.T, s *Service, user string) []*apiv1.DeviceKey {
	t.Helper()
	answer, err := s.ListDeviceKeys(as(t, user), nil)
	if err != nil {
		t.Fatal(err)
	}
	return answer.Keys
}

func refused(t *testing.T, name string, err error, code connect.Code) {
	t.Helper()
	if connect.CodeOf(err) != code || err == nil {
		t.Errorf("%s: got %v, want %v", name, err, code)
	}
}

func TestRegisterListRemove(t *testing.T) {
	s, _ := open(t)
	first, second := newDevice(t), newDevice(t)
	for _, it := range []device{first, second} {
		if _, err := s.RegisterDeviceKey(as(t, "ada"), it.request(t, challengeFor(t, s, "ada"))); err != nil {
			t.Fatal(err)
		}
	}

	// The same key again is an update, and another account can have it too.
	again := first.request(t, challengeFor(t, s, "ada"))
	again.Name, again.Level, again.DegradedReason = " Desk ", levelHardware, ""
	answer, err := s.RegisterDeviceKey(as(t, "ada"), again)
	if err != nil {
		t.Fatal(err)
	}
	if got := answer.Key; got.Name != "Desk" || got.Level != levelHardware || got.DegradedReason != "" || got.RegisteredAt == nil {
		t.Errorf("got %v", got)
	}
	if _, err := s.RegisterDeviceKey(as(t, "bob"), first.request(t, challengeFor(t, s, "bob"))); err != nil {
		t.Fatal(err)
	}
	if got := keysOf(t, s, "ada"); len(got) != 2 || got[0].PublicKey != first.public || got[1].DegradedReason != "linux" {
		t.Errorf("got %v", got)
	}

	// Twice, because a client repeats what it got no answer for.
	for range 2 {
		if _, err := s.RemoveDeviceKey(as(t, "ada"), &apiv1.RemoveDeviceKeyRequest{PublicKey: first.public}); err != nil {
			t.Fatal(err)
		}
	}
	if got := keysOf(t, s, "ada"); len(got) != 1 || got[0].PublicKey != second.public {
		t.Errorf("got %v", got)
	}
	if got := keysOf(t, s, "bob"); len(got) != 1 {
		t.Errorf("removed the key of another account: %v", got)
	}
}

func TestChallengeIsForOneUseOfOneUser(t *testing.T) {
	s, database := open(t)
	it := newDevice(t)

	used := it.request(t, challengeFor(t, s, "ada"))
	if _, err := s.RegisterDeviceKey(as(t, "ada"), used); err != nil {
		t.Fatal(err)
	}
	_, err := s.RegisterDeviceKey(as(t, "ada"), used)
	refused(t, "used", err, connect.CodeFailedPrecondition)

	_, err = s.RegisterDeviceKey(as(t, "bob"), it.request(t, challengeFor(t, s, "ada")))
	refused(t, "of another user", err, connect.CodeFailedPrecondition)

	expired := it.request(t, challengeFor(t, s, "bob"))
	if _, err := database.Owner.Exec(t.Context(), `UPDATE device_key_challenges SET expires_at = now() WHERE user_id = 'bob'`); err != nil {
		t.Fatal(err)
	}
	_, err = s.RegisterDeviceKey(as(t, "bob"), expired)
	refused(t, "expired", err, connect.CodeFailedPrecondition)

	// The next one clears those that are over.
	challengeFor(t, s, "bob")
	var left int
	if err := database.Owner.QueryRow(t.Context(), `SELECT count(*) FROM device_key_challenges WHERE user_id = 'bob'`).Scan(&left); err != nil || left != 1 {
		t.Errorf("%d challenges are left: %v", left, err)
	}
	if got := keysOf(t, s, "bob"); len(got) != 0 {
		t.Errorf("got %v", got)
	}
}

func TestWhatIsNotAccepted(t *testing.T) {
	// Refused before the database is asked.
	s, it := &Service{}, newDevice(t)
	challenge := encoding.EncodeToString(make([]byte, challengeBytes))
	for name, change := range map[string]func(*apiv1.RegisterDeviceKeyRequest){
		"key of another device": func(r *apiv1.RegisterDeviceKeyRequest) { r.PublicKey = newDevice(t).public },
		"no key":                func(r *apiv1.RegisterDeviceKeyRequest) { r.PublicKey = "" },
		"not on the curve": func(r *apiv1.RegisterDeviceKeyRequest) {
			r.PublicKey = encoding.EncodeToString(append([]byte{4}, make([]byte, 64)...))
		},
		"another challenge": func(r *apiv1.RegisterDeviceKeyRequest) {
			r.Challenge = encoding.EncodeToString(append(make([]byte, challengeBytes-1), 1))
		},
		"short challenge":     func(r *apiv1.RegisterDeviceKeyRequest) { r.Challenge = "AAAA" },
		"no signature":        func(r *apiv1.RegisterDeviceKeyRequest) { r.Signature = "" },
		"no name":             func(r *apiv1.RegisterDeviceKeyRequest) { r.Name = " " },
		"long name":           func(r *apiv1.RegisterDeviceKeyRequest) { r.Name = strings.Repeat("ö", maxName+1) },
		"no platform":         func(r *apiv1.RegisterDeviceKeyRequest) { r.Platform = "" },
		"unknown level":       func(r *apiv1.RegisterDeviceKeyRequest) { r.Level = "best" },
		"reason for hardware": func(r *apiv1.RegisterDeviceKeyRequest) { r.Level = levelHardware },
	} {
		request := it.request(t, challenge)
		change(request)
		_, err := s.RegisterDeviceKey(as(t, "ada"), request)
		refused(t, name, err, connect.CodeInvalidArgument)
	}
	_, err := s.RemoveDeviceKey(as(t, "ada"), &apiv1.RemoveDeviceKeyRequest{})
	refused(t, "remove nothing", err, connect.CodeInvalidArgument)
}
