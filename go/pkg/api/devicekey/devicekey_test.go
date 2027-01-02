package devicekey

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/mldsa"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
)

// The cases are those of packages/device-key, which signs.
func TestSignaturesAsInTypeScript(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/device-key/src/bothLanguages/signatures.json")
	if err != nil {
		t.Fatal(err)
	}
	var shared struct {
		Context string
		Keys    []struct {
			Algorithm, PublicKey string
			Cases                []struct {
				Name, Challenge, Signature string
				Valid                      bool
			}
		}
	}
	if err := json.Unmarshal(raw, &shared); err != nil {
		t.Fatal(err)
	}
	if shared.Context != registering || len(shared.Keys) != 2 {
		t.Fatalf("the file is for %q and has %d keys", shared.Context, len(shared.Keys))
	}
	for _, one := range shared.Keys {
		key, err := parsePublicKey(one.PublicKey)
		if err != nil {
			t.Fatal(err)
		}
		if len(one.Cases) == 0 {
			t.Errorf("%s: no cases", one.Algorithm)
		}
		for _, it := range one.Cases {
			challenge, err := encoding.DecodeString(it.Challenge)
			if err != nil {
				t.Fatal(err)
			}
			if got := signed(key, registering, challenge, it.Signature); got != it.Valid {
				t.Errorf("%s, %s: got %v", one.Algorithm, it.Name, got)
			}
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
	r, s, err := ecdsa.Sign(rand.Reader, d.private, digest(es256, registering, payload))
	if err != nil {
		t.Fatal(err)
	}
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return &apiv1.RegisterDeviceKeyRequest{
		Challenge: challenge, PublicKey: d.public, Signature: encoding.EncodeToString(signature),
		Name: "Laptop", Platform: "linux", Level: "system", DegradedReason: "linux",
		DeviceId: "0a1b2c",
	}
}

// An ML-DSA key is much longer than a point, and is kept and listed like one.
func TestRegisterMLDSA(t *testing.T) {
	s, _ := open(t)
	private, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		t.Fatal(err)
	}
	request := newDevice(t).request(t, challengeFor(t, s, "ada"))
	request.PublicKey = encoding.EncodeToString(private.PublicKey().Bytes())
	_, err = s.RegisterDeviceKey(as(t, "ada"), request)
	refused(t, "signature of another key", err, connect.CodeInvalidArgument)

	payload, err := encoding.DecodeString(request.Challenge)
	if err != nil {
		t.Fatal(err)
	}
	signature, err := private.Sign(nil, digest(mldsa65, registering, payload), nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Signature = encoding.EncodeToString(signature)
	if _, err := s.RegisterDeviceKey(as(t, "ada"), request); err != nil {
		t.Fatal(err)
	}
	if got := keysOf(t, s, "ada"); len(got) != 1 || got[0].PublicKey != request.PublicKey {
		t.Errorf("got %v", got)
	}
}

func as(t *testing.T, user string) context.Context {
	return identity.With(t.Context(), identity.Identity{UserID: user})
}

func open(t *testing.T) (*Service, *miniredis.Miniredis) {
	t.Helper()
	server := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: server.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	return New(client, func() time.Time {
		now = now.Add(time.Second)
		return now
	}).(*Service), server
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
	s, server := open(t)
	first, second := newDevice(t), newDevice(t)
	for _, it := range []device{first, second} {
		if _, err := s.RegisterDeviceKey(as(t, "ada"), it.request(t, challengeFor(t, s, "ada"))); err != nil {
			t.Fatal(err)
		}
	}

	// The same key again is an update, and another account can have it too.
	again := first.request(t, challengeFor(t, s, "ada"))
	again.Name, again.Level, again.DegradedReason = " Desk ", levelHardware, ""
	// As an older app on the same computer does it.
	again.DeviceId = ""
	answer, err := s.RegisterDeviceKey(as(t, "ada"), again)
	if err != nil {
		t.Fatal(err)
	}
	if got := answer.Key; got.Name != "Desk" || got.Level != levelHardware || got.DegradedReason != "" || got.DeviceId != "0a1b2c" || got.RegisteredAt.AsTime().Second() != 1 {
		t.Errorf("got %v", got)
	}
	if _, err := s.RegisterDeviceKey(as(t, "bob"), first.request(t, challengeFor(t, s, "bob"))); err != nil {
		t.Fatal(err)
	}
	if got := keysOf(t, s, "ada"); len(got) != 2 || got[0].PublicKey != first.public || got[1].DegradedReason != "linux" || got[1].DeviceId != "0a1b2c" {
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

	// What the comment on prefix says about starting over.
	for _, key := range server.Keys() {
		if !strings.HasPrefix(key, "device-keys:") {
			t.Errorf("%s is not below the prefix", key)
		}
		if ttl := server.TTL(key); ttl != 0 {
			t.Errorf("%s is dropped after %s", key, ttl)
		}
	}
	server.FlushAll()
	if got := keysOf(t, s, "ada"); len(got) != 0 {
		t.Errorf("got %v", got)
	}
}

func TestTooManyKeys(t *testing.T) {
	s, server := open(t)
	for i := range maxKeys {
		server.HSet(registered+"ada", fmt.Sprint(i), "{}")
	}
	it := newDevice(t)
	_, err := s.RegisterDeviceKey(as(t, "ada"), it.request(t, challengeFor(t, s, "ada")))
	refused(t, "one more", err, connect.CodeResourceExhausted)

	server.HSet(registered+"ada", it.public, "{}")
	if _, err := s.RegisterDeviceKey(as(t, "ada"), it.request(t, challengeFor(t, s, "ada"))); err != nil {
		t.Errorf("an update: %v", err)
	}
}

func TestTooManyKeysAtOnce(t *testing.T) {
	s, server := open(t)
	for i := range maxKeys - 1 {
		server.HSet(registered+"ada", fmt.Sprint(i), "{}")
	}
	var wait sync.WaitGroup
	var kept atomic.Int32
	for i := range 50 {
		wait.Go(func() {
			if ok, err := s.store.put(t.Context(), "ada", fmt.Sprint("new", i), registration{}); err != nil {
				t.Error(err)
			} else if ok {
				kept.Add(1)
			}
		})
	}
	wait.Wait()
	if keys, err := s.store.keys(t.Context(), "ada"); err != nil || len(keys) != maxKeys || kept.Load() != 1 {
		t.Errorf("%d keys, %d of them new, %v", len(keys), kept.Load(), err)
	}
}

func TestWithoutRedis(t *testing.T) {
	_, err := New(nil, time.Now).ListDeviceKeys(as(t, "ada"), nil)
	refused(t, "none", err, connect.CodeUnimplemented)

	s, server := open(t)
	server.Close()
	// Never an empty list: the app would take the device for one that is not registered.
	if answer, err := s.ListDeviceKeys(as(t, "ada"), nil); err == nil {
		t.Errorf("got %v", answer)
	}
}

func TestChallengeIsForOneUseOfOneUser(t *testing.T) {
	s, server := open(t)
	it := newDevice(t)

	used := it.request(t, challengeFor(t, s, "ada"))
	if _, err := s.RegisterDeviceKey(as(t, "ada"), used); err != nil {
		t.Fatal(err)
	}
	_, err := s.RegisterDeviceKey(as(t, "ada"), used)
	refused(t, "used", err, connect.CodeFailedPrecondition)

	replaced := it.request(t, challengeFor(t, s, "ada"))
	latest := it.request(t, challengeFor(t, s, "ada"))
	_, err = s.RegisterDeviceKey(as(t, "ada"), replaced)
	refused(t, "replaced", err, connect.CodeFailedPrecondition)
	if _, err := s.RegisterDeviceKey(as(t, "ada"), latest); err != nil {
		t.Errorf("a wrong one used up the latest: %v", err)
	}

	_, err = s.RegisterDeviceKey(as(t, "bob"), it.request(t, challengeFor(t, s, "ada")))
	refused(t, "of another user", err, connect.CodeFailedPrecondition)

	expired := it.request(t, challengeFor(t, s, "bob"))
	server.FastForward(validity)
	_, err = s.RegisterDeviceKey(as(t, "bob"), expired)
	refused(t, "expired", err, connect.CodeFailedPrecondition)

	if got := keysOf(t, s, "bob"); len(got) != 0 {
		t.Errorf("got %v", got)
	}
}

func TestWhatIsNotAccepted(t *testing.T) {
	// Refused before Redis is asked.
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
		"bad device id":       func(r *apiv1.RegisterDeviceKeyRequest) { r.DeviceId = "a b" },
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

func TestQuantumTagStyle(t *testing.T) {
	s, server := open(t)
	style := func(user string) string {
		t.Helper()
		answer, err := s.GetQuantumTagStyle(as(t, user), nil)
		if err != nil {
			t.Fatal(err)
		}
		return answer.Style
	}
	if got := style("ada"); got != "" {
		t.Errorf("before a choice: got %q", got)
	}
	for _, one := range []string{"titanium", "black-gold"} {
		if _, err := s.SetQuantumTagStyle(as(t, "ada"), &apiv1.SetQuantumTagStyleRequest{Style: one}); err != nil {
			t.Fatal(err)
		}
		if got := style("ada"); got != one {
			t.Errorf("got %q, not %q", got, one)
		}
	}
	if got := style("bob"); got != "" {
		t.Errorf("another user has %q", got)
	}
	for _, bad := range []string{"", "Black Gold", strings.Repeat("a", 33)} {
		_, err := s.SetQuantumTagStyle(as(t, "ada"), &apiv1.SetQuantumTagStyleRequest{Style: bad})
		refused(t, bad, err, connect.CodeInvalidArgument)
	}
	for _, key := range server.Keys() {
		if !strings.HasPrefix(key, prefix) {
			t.Errorf("%q is not below %q", key, prefix)
		}
	}
}
