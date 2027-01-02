package devicekey

import (
	"context"
	"crypto/ecdsa"
	"crypto/mlkem"
	"crypto/rand"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"github.com/redis/go-redis/v9"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
)

// The file is what packages/device-key made.
func TestMasterKeyAsInTypeScript(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/device-key/src/bothLanguages/masterKey.json")
	if err != nil {
		t.Fatal(err)
	}
	var shared struct {
		UserID, EncryptionKey, EncryptionKeySignature string
		Share                                         struct{ MasterKeyID, PublicKey, Sealed, SealedBy, Signature string }
	}
	if err := json.Unmarshal(raw, &shared); err != nil {
		t.Fatal(err)
	}
	key, err := parsePublicKey(shared.Share.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if !encryptionKeyOf(key, shared.EncryptionKey, shared.EncryptionKeySignature) {
		t.Error("refused the encryption key")
	}

	s, server := open(t)
	for _, user := range []string{shared.UserID, "user_bob"} {
		server.HSet(registered+user, shared.Share.PublicKey, "{}")
	}
	it := &apiv1.MasterKeyShare{
		MasterKeyId: shared.Share.MasterKeyID, PublicKey: shared.Share.PublicKey, Sealed: shared.Share.Sealed,
		SealedBy: shared.Share.SealedBy, Signature: shared.Share.Signature,
	}
	_, err = s.CreateMasterKey(as(t, "user_bob"), &apiv1.CreateMasterKeyRequest{Share: it})
	refused(t, "share of another account", err, connect.CodeInvalidArgument)
	if _, err := s.CreateMasterKey(as(t, shared.UserID), &apiv1.CreateMasterKeyRequest{Share: it}); err != nil {
		t.Fatal(err)
	}
}

func (d device) sign(t *testing.T, purpose string, payload []byte) string {
	t.Helper()
	r, s, err := ecdsa.Sign(rand.Reader, d.private, digest(es256, purpose, payload))
	if err != nil {
		t.Fatal(err)
	}
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return encoding.EncodeToString(signature)
}

// share is a good one as far as the server can tell, for the master key that is
// named with the letter.
func (d device) share(t *testing.T, user, letter string, to device) *apiv1.MasterKeyShare {
	t.Helper()
	sealed := make([]byte, sealedSize)
	_, _ = rand.Read(sealed)
	id := strings.Repeat(letter, 22)
	return &apiv1.MasterKeyShare{
		MasterKeyId: id, PublicKey: to.public, Sealed: encoding.EncodeToString(sealed), SealedBy: d.public,
		Signature: d.sign(t, sharing, frame([]byte(user), []byte(id), []byte(to.public), sealed)),
	}
}

func (d device) register(t *testing.T, s *Service, user string) {
	t.Helper()
	if _, err := s.RegisterDeviceKey(as(t, user), d.request(t, challengeFor(t, s, user))); err != nil {
		t.Fatal(err)
	}
}

func sharesOf(t *testing.T, s *Service, user string) []*apiv1.MasterKeyShare {
	t.Helper()
	answer, err := s.GetMasterKey(as(t, user), nil)
	if err != nil {
		t.Fatal(err)
	}
	return answer.Shares
}

func TestMasterKey(t *testing.T) {
	s, server := open(t)
	first, second := newDevice(t), newDevice(t)
	first.register(t, s, "ada")
	second.register(t, s, "ada")
	create := func(it *apiv1.MasterKeyShare) error {
		_, err := s.CreateMasterKey(as(t, "ada"), &apiv1.CreateMasterKeyRequest{Share: it})
		return err
	}
	give := func(it *apiv1.MasterKeyShare) error {
		_, err := s.ShareMasterKey(as(t, "ada"), &apiv1.ShareMasterKeyRequest{Share: it})
		return err
	}
	remove := func(it device) {
		t.Helper()
		// Twice, because a client repeats what it got no answer for.
		for range 2 {
			if _, err := s.RemoveDeviceKey(as(t, "ada"), &apiv1.RemoveDeviceKeyRequest{PublicKey: it.public}); err != nil {
				t.Fatal(err)
			}
		}
	}

	if got := sharesOf(t, s, "ada"); len(got) != 0 {
		t.Errorf("before there is one: %v", got)
	}
	refused(t, "share without a master key", give(first.share(t, "ada", "a", second)), connect.CodeFailedPrecondition)
	refused(t, "first share for another device", create(first.share(t, "ada", "a", second)), connect.CodeInvalidArgument)
	own := first.share(t, "ada", "a", first)
	if err := create(own); err != nil {
		t.Fatal(err)
	}
	refused(t, "a second one", create(second.share(t, "ada", "b", second)), connect.CodeAlreadyExists)
	refused(t, "share of another master key", give(second.share(t, "ada", "b", second)), connect.CodeFailedPrecondition)
	if got := sharesOf(t, s, "ada"); len(got) != 1 || got[0].Sealed != own.Sealed || got[0].MasterKeyId != own.MasterKeyId || got[0].SealedBy != first.public || got[0].Signature != own.Signature {
		t.Errorf("got %v", got)
	}
	if err := give(first.share(t, "ada", "a", second)); err != nil {
		t.Fatal(err)
	}
	if got := sharesOf(t, s, "ada"); len(got) != 2 {
		t.Errorf("got %v", got)
	}
	if got := sharesOf(t, s, "bob"); len(got) != 0 {
		t.Errorf("another account has %v", got)
	}

	// The device that made it goes, and the other one still has it.
	remove(first)
	if got := sharesOf(t, s, "ada"); len(got) != 1 || got[0].PublicKey != second.public {
		t.Errorf("got %v", got)
	}
	remove(second)
	if server.Exists(masterKeys + "ada") {
		t.Error("kept a master key that no device can open")
	}

	first.register(t, s, "ada")
	if err := create(first.share(t, "ada", "c", first)); err != nil {
		t.Fatal(err)
	}
	reset := func(letter string) {
		t.Helper()
		if _, err := s.RemoveMasterKey(as(t, "ada"), &apiv1.RemoveMasterKeyRequest{MasterKeyId: strings.Repeat(letter, 22)}); err != nil {
			t.Fatal(err)
		}
	}
	reset("a")
	if got := sharesOf(t, s, "ada"); len(got) != 1 {
		t.Error("removed another master key than the one asked for")
	}
	reset("c")
	reset("c")
	if got := sharesOf(t, s, "ada"); len(got) != 0 {
		t.Errorf("got %v", got)
	}
	for _, key := range server.Keys() {
		if !strings.HasPrefix(key, prefix) {
			t.Errorf("%q is not below %q", key, prefix)
		}
	}
}

// before runs once, just before the next command with this name.
type before struct {
	command string
	run     func()
}

func (b *before) DialHook(next redis.DialHook) redis.DialHook { return next }

func (b *before) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}

func (b *before) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, command redis.Cmder) error {
		if run := b.run; run != nil && command.Name() == b.command {
			b.run = nil
			run()
		}
		return next(ctx, command)
	}
}

func TestShareForADeviceThatIsBeingRemoved(t *testing.T) {
	for name, command := range map[string]string{
		"while it is removed":               "hdel",
		"after the check, before the write": "evalsha",
	} {
		t.Run(name, func(t *testing.T) {
			s, server := open(t)
			first, second := newDevice(t), newDevice(t)
			first.register(t, s, "ada")
			second.register(t, s, "ada")
			if _, err := s.CreateMasterKey(as(t, "ada"), &apiv1.CreateMasterKeyRequest{Share: first.share(t, "ada", "a", first)}); err != nil {
				t.Fatal(err)
			}
			give := func() error {
				_, err := s.ShareMasterKey(as(t, "ada"), &apiv1.ShareMasterKeyRequest{Share: first.share(t, "ada", "a", second)})
				return err
			}
			remove := func(it device) {
				if _, err := s.RemoveDeviceKey(as(t, "ada"), &apiv1.RemoveDeviceKeyRequest{PublicKey: it.public}); err != nil {
					t.Error(err)
				}
			}

			hook := &before{command: command}
			s.store.redis.AddHook(hook)
			if command == "hdel" {
				hook.run = func() {
					if err := give(); err != nil {
						t.Error(err)
					}
				}
				remove(second)
			} else {
				hook.run = func() { remove(second) }
				refused(t, "share for a removed device", give(), connect.CodeFailedPrecondition)
			}
			if got := sharesOf(t, s, "ada"); len(got) != 1 || got[0].PublicKey != first.public {
				t.Errorf("got %v", got)
			}
			remove(first)
			if server.Exists(masterKeys + "ada") {
				t.Error("kept a master key that no device can open")
			}
		})
	}
}

func TestSharesThatAreNotAccepted(t *testing.T) {
	s, _ := open(t)
	own, stranger := newDevice(t), newDevice(t)
	own.register(t, s, "ada")
	ctx := as(t, "ada")
	create := func(ctx context.Context, it *apiv1.MasterKeyShare) error {
		_, err := s.CreateMasterKey(ctx, &apiv1.CreateMasterKeyRequest{Share: it})
		return err
	}
	for name, change := range map[string]func(*apiv1.MasterKeyShare){
		"no id":          func(r *apiv1.MasterKeyShare) { r.MasterKeyId = "" },
		"another id":     func(r *apiv1.MasterKeyShare) { r.MasterKeyId = strings.Repeat("b", 22) },
		"plain text":     func(r *apiv1.MasterKeyShare) { r.Sealed = encoding.EncodeToString(make([]byte, 32)) },
		"other content":  func(r *apiv1.MasterKeyShare) { r.Sealed = encoding.EncodeToString(make([]byte, sealedSize)) },
		"another device": func(r *apiv1.MasterKeyShare) { r.PublicKey = stranger.public },
		"another maker":  func(r *apiv1.MasterKeyShare) { r.SealedBy = stranger.public },
		"no maker":       func(r *apiv1.MasterKeyShare) { r.SealedBy = "" },
		"no signature":   func(r *apiv1.MasterKeyShare) { r.Signature = "" },
	} {
		it := own.share(t, "ada", "a", own)
		change(it)
		refused(t, name, create(ctx, it), connect.CodeInvalidArgument)
	}
	refused(t, "nothing", create(ctx, nil), connect.CodeInvalidArgument)
	refused(t, "device that is not registered", create(ctx, stranger.share(t, "ada", "a", stranger)), connect.CodeFailedPrecondition)
	_, err := s.RemoveMasterKey(ctx, &apiv1.RemoveMasterKeyRequest{})
	refused(t, "remove nothing", err, connect.CodeInvalidArgument)
}

func TestEncryptionKey(t *testing.T) {
	s, _ := open(t)
	it, other := newDevice(t), newDevice(t)
	decapsulation, err := mlkem.GenerateKey768()
	if err != nil {
		t.Fatal(err)
	}
	point, err := encoding.DecodeString(other.public)
	if err != nil {
		t.Fatal(err)
	}
	raw := append(point, decapsulation.EncapsulationKey().Bytes()...)
	register := func(key []byte, signature string) error {
		request := it.request(t, challengeFor(t, s, "ada"))
		request.EncryptionKey, request.EncryptionKeySignature = encoding.EncodeToString(key), signature
		_, err := s.RegisterDeviceKey(as(t, "ada"), request)
		return err
	}
	good := it.sign(t, encrypting, raw)
	if err := register(raw, good); err != nil {
		t.Fatal(err)
	}
	offCurve := append([]byte{4}, raw[1:]...)
	offCurve[1] ^= 1
	tooLarge := append([]byte{}, raw...)
	tooLarge[pointSize], tooLarge[pointSize+1] = 0xff, 0xff
	for name, err := range map[string]error{
		"no signature":             register(raw, ""),
		"no key":                   register(nil, good),
		"another purpose":          register(raw, it.sign(t, registering, raw)),
		"signed by another":        register(raw, other.sign(t, encrypting, raw)),
		"half of it":               register(point, it.sign(t, encrypting, point)),
		"a point off the curve":    register(offCurve, it.sign(t, encrypting, offCurve)),
		"a key that is not ML-KEM": register(tooLarge, it.sign(t, encrypting, tooLarge)),
	} {
		refused(t, name, err, connect.CodeInvalidArgument)
	}

	// An older app on the same computer registers again without it.
	it.register(t, s, "ada")
	if got := keysOf(t, s, "ada"); len(got) != 1 || got[0].EncryptionKey != encoding.EncodeToString(raw) || got[0].EncryptionKeySignature != good {
		t.Errorf("got %v", got)
	}
}
