package devicekey

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
)

// The file is what packages/device-key made.
func TestRecoveryAsInTypeScript(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/device-key/src/bothLanguages/masterKeyRecovery.json")
	if err != nil {
		t.Fatal(err)
	}
	var shared struct {
		UserID, Auth string
		Share        struct{ MasterKeyID, PublicKey, Sealed, SealedBy, Signature string }
		Recovery     struct{ MasterKeyID, Kind, ID, AuthHash, Sealed, SealedBy, Signature string }
	}
	if err := json.Unmarshal(raw, &shared); err != nil {
		t.Fatal(err)
	}
	s, server := open(t)
	server.HSet(registered+shared.UserID, shared.Share.PublicKey, "{}")
	if _, err := s.CreateMasterKey(as(t, shared.UserID), &apiv1.CreateMasterKeyRequest{Share: &apiv1.MasterKeyShare{
		MasterKeyId: shared.Share.MasterKeyID, PublicKey: shared.Share.PublicKey, Sealed: shared.Share.Sealed,
		SealedBy: shared.Share.SealedBy, Signature: shared.Share.Signature,
	}}); err != nil {
		t.Fatal(err)
	}
	it := &apiv1.AddMasterKeyRecoveryRequest{Recovery: &apiv1.MasterKeyRecovery{
		MasterKeyId: shared.Recovery.MasterKeyID, Kind: shared.Recovery.Kind, Id: shared.Recovery.ID,
		AuthHash: shared.Recovery.AuthHash, Sealed: shared.Recovery.Sealed, SealedBy: shared.Recovery.SealedBy,
		Signature: shared.Recovery.Signature,
	}}
	_, err = s.AddMasterKeyRecovery(as(t, "user_bob"), it)
	refused(t, "recovery of another account", err, connect.CodeInvalidArgument)
	if _, err := s.AddMasterKeyRecovery(as(t, shared.UserID), it); err != nil {
		t.Fatal(err)
	}
	got, err := s.OpenMasterKeyRecovery(as(t, shared.UserID), &apiv1.OpenMasterKeyRecoveryRequest{
		Kind: shared.Recovery.Kind, Id: shared.Recovery.ID, Auth: shared.Auth,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Sealed != shared.Recovery.Sealed || got.MasterKeyId != shared.Recovery.MasterKeyID {
		t.Errorf("got %v", got)
	}
}

// recovery is a good one as far as the server can tell, for who has auth.
func (d device) recovery(t *testing.T, user, letter, kind, id, auth string) *apiv1.MasterKeyRecovery {
	t.Helper()
	sealed := make([]byte, sealedWithSecretSize)
	_, _ = rand.Read(sealed)
	hash := sha256.Sum256([]byte(auth))
	it := &apiv1.MasterKeyRecovery{
		MasterKeyId: strings.Repeat(letter, 22), Kind: kind, Id: id,
		AuthHash: encoding.EncodeToString(hash[:]), Sealed: encoding.EncodeToString(sealed), SealedBy: d.public,
	}
	it.Signature = d.sign(t, recovering, frame([]byte(user), []byte(it.MasterKeyId), []byte(kind), []byte(id), []byte(it.AuthHash), sealed))
	return it
}

func TestRecovery(t *testing.T) {
	s, server := open(t)
	ctx := as(t, "ada")
	first, second := newDevice(t), newDevice(t)
	first.register(t, s, "ada")
	second.register(t, s, "ada")
	add := func(it *apiv1.MasterKeyRecovery) error {
		_, err := s.AddMasterKeyRecovery(ctx, &apiv1.AddMasterKeyRecoveryRequest{Recovery: it})
		return err
	}
	open := func(kind, id, auth string) (*apiv1.OpenMasterKeyRecoveryResponse, error) {
		return s.OpenMasterKeyRecovery(ctx, &apiv1.OpenMasterKeyRecoveryRequest{Kind: kind, Id: id, Auth: auth})
	}
	remove := func(kind, id string) {
		t.Helper()
		for range 2 {
			if _, err := s.RemoveMasterKeyRecovery(ctx, &apiv1.RemoveMasterKeyRecoveryRequest{Kind: kind, Id: id}); err != nil {
				t.Fatal(err)
			}
		}
	}
	got := func() string {
		t.Helper()
		answer, err := s.GetMasterKey(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		out := fmt.Sprintf("%.1s %d", answer.MasterKeyId, len(answer.Shares))
		for _, it := range answer.RecoveryMethods {
			out += " " + it.Kind + ":" + it.Id
			if it.Name != "" {
				out += " (" + it.Name + ")"
			}
		}
		return out
	}

	refused(t, "without a master key", add(first.recovery(t, "ada", "a", "code", "code", "x")), connect.CodeFailedPrecondition)
	if server.Exists(masterKeys + "ada") {
		t.Error("kept a recovery without a master key")
	}
	if _, err := s.CreateMasterKey(ctx, &apiv1.CreateMasterKeyRequest{Share: first.share(t, "ada", "a", first)}); err != nil {
		t.Fatal(err)
	}
	refused(t, "by a device without it", add(second.recovery(t, "ada", "a", "code", "code", "x")), connect.CodeFailedPrecondition)
	refused(t, "of another master key", add(first.recovery(t, "ada", "b", "code", "code", "x")), connect.CodeFailedPrecondition)
	_, err := open("code", "code", "x")
	refused(t, "open before there is one", err, connect.CodeNotFound)

	passkey := first.recovery(t, "ada", "a", "passkey", "key_1", "derived")
	passkey.Name = "Chrome · macOS"
	code := first.recovery(t, "ada", "a", "code", "code", "new")
	for _, it := range []*apiv1.MasterKeyRecovery{passkey, first.recovery(t, "ada", "a", "code", "code", "old"), code} {
		if err := add(it); err != nil {
			t.Fatal(err)
		}
	}
	if got := got(); got != "a 1 passkey:key_1 (Chrome · macOS) code:code" {
		t.Errorf("got %q", got)
	}
	_, err = open("code", "code", "old")
	refused(t, "with the code that was replaced", err, connect.CodePermissionDenied)
	_, err = open("passkey", "key_1", "new")
	refused(t, "with what is for another way", err, connect.CodePermissionDenied)
	_, err = open("passkey", "key_1", passkey.AuthHash)
	refused(t, "with the hash", err, connect.CodePermissionDenied)
	_, err = s.OpenMasterKeyRecovery(as(t, "bob"), &apiv1.OpenMasterKeyRecoveryRequest{Kind: "code", Id: "code", Auth: "new"})
	refused(t, "by another account", err, connect.CodeNotFound)

	// All devices are lost. The master key stays, and a new device gets it back.
	for _, it := range []device{first, second} {
		if _, err := s.RemoveDeviceKey(ctx, &apiv1.RemoveDeviceKeyRequest{PublicKey: it.public}); err != nil {
			t.Fatal(err)
		}
	}
	if got := got(); got != "a 0 passkey:key_1 (Chrome · macOS) code:code" {
		t.Errorf("got %q", got)
	}
	opened, err := open("code", "code", "new")
	if err != nil {
		t.Fatal(err)
	}
	if opened.Sealed != code.Sealed || opened.MasterKeyId != code.MasterKeyId {
		t.Errorf("got %v", opened)
	}
	third := newDevice(t)
	third.register(t, s, "ada")
	if _, err := s.ShareMasterKey(ctx, &apiv1.ShareMasterKeyRequest{Share: third.share(t, "ada", "a", third)}); err != nil {
		t.Fatal(err)
	}

	remove("code", "code")
	if got := got(); got != "a 1 passkey:key_1 (Chrome · macOS)" {
		t.Errorf("got %q", got)
	}
	if _, err := s.RemoveDeviceKey(ctx, &apiv1.RemoveDeviceKeyRequest{PublicKey: third.public}); err != nil {
		t.Fatal(err)
	}
	remove("passkey", "key_1")
	if server.Exists(masterKeys + "ada") {
		t.Error("kept a master key that nothing can open")
	}
}

func TestResetTakesRecovery(t *testing.T) {
	s, server := open(t)
	it := newDevice(t)
	it.register(t, s, "ada")
	if _, err := s.CreateMasterKey(as(t, "ada"), &apiv1.CreateMasterKeyRequest{Share: it.share(t, "ada", "a", it)}); err != nil {
		t.Fatal(err)
	}
	for n := range maxWays + 1 {
		_, err := s.AddMasterKeyRecovery(as(t, "ada"), &apiv1.AddMasterKeyRecoveryRequest{
			Recovery: it.recovery(t, "ada", "a", "passkey", fmt.Sprintf("key_%d", n), "x"),
		})
		if n < maxWays && err != nil {
			t.Fatal(err)
		}
		if n == maxWays {
			refused(t, "too many", err, connect.CodeResourceExhausted)
		}
	}
	if _, err := s.RemoveMasterKey(as(t, "ada"), &apiv1.RemoveMasterKeyRequest{MasterKeyId: strings.Repeat("a", 22)}); err != nil {
		t.Fatal(err)
	}
	if server.Exists(masterKeys + "ada") {
		t.Error("a reset left something behind")
	}
}

func TestRecoveryThatIsNotAccepted(t *testing.T) {
	s, _ := open(t)
	it := newDevice(t)
	for name, change := range map[string]func(*apiv1.MasterKeyRecovery){
		"master key": func(r *apiv1.MasterKeyRecovery) { r.MasterKeyId = "" },
		"kind":       func(r *apiv1.MasterKeyRecovery) { r.Kind = "sms" },
		"id":         func(r *apiv1.MasterKeyRecovery) { r.Id = "a:b" },
		"hash":       func(r *apiv1.MasterKeyRecovery) { r.AuthHash = "x" },
		"sealed":     func(r *apiv1.MasterKeyRecovery) { r.Sealed = r.Sealed[:40] },
		"maker":      func(r *apiv1.MasterKeyRecovery) { r.SealedBy = newDevice(t).public },
		"signature":  func(r *apiv1.MasterKeyRecovery) { r.Signature = "" },
	} {
		recovery := proto.Clone(it.recovery(t, "ada", "a", "passkey", "key", "x")).(*apiv1.MasterKeyRecovery)
		change(recovery)
		_, err := s.AddMasterKeyRecovery(as(t, "ada"), &apiv1.AddMasterKeyRecoveryRequest{Recovery: recovery})
		refused(t, name, err, connect.CodeInvalidArgument)
	}
	_, err := s.AddMasterKeyRecovery(as(t, "ada"), &apiv1.AddMasterKeyRecoveryRequest{})
	refused(t, "nothing", err, connect.CodeInvalidArgument)
	_, err = s.OpenMasterKeyRecovery(as(t, "ada"), &apiv1.OpenMasterKeyRecoveryRequest{Kind: "code", Id: "code"})
	refused(t, "no auth", err, connect.CodeInvalidArgument)
}

func TestPasskeyRequest(t *testing.T) {
	s, server := open(t)
	raw, err := os.ReadFile("../../../../packages/device-key/src/bothLanguages/masterKey.json")
	if err != nil {
		t.Fatal(err)
	}
	var shared struct{ EncryptionKey string }
	if err := json.Unmarshal(raw, &shared); err != nil {
		t.Fatal(err)
	}
	id := strings.Repeat("a", 43)
	ask := func(id string) error {
		_, err := s.CreatePasskeyRequest(as(t, "ada"), &apiv1.CreatePasskeyRequestRequest{
			EncryptionKey: shared.EncryptionKey, Id: id, Purpose: "add", Name: " Laptop ",
		})
		return err
	}
	answer := func(user, id, text string) error {
		_, err := s.AnswerPasskeyRequest(as(t, user), &apiv1.AnswerPasskeyRequestRequest{Id: id, Answer: text})
		return err
	}
	get := func(user, id string) (*apiv1.GetPasskeyRequestResponse, error) {
		return s.GetPasskeyRequest(as(t, user), &apiv1.GetPasskeyRequestRequest{Id: id})
	}

	refused(t, "answer to nothing", answer("ada", id, "YQ"), connect.CodeFailedPrecondition)
	_, err = get("ada", "")
	refused(t, "no id", err, connect.CodeNotFound)
	if err := ask(id); err != nil {
		t.Fatal(err)
	}
	_, err = get("bob", id)
	refused(t, "of another account", err, connect.CodeNotFound)
	refused(t, "answer by another account", answer("bob", id, "YQ"), connect.CodeFailedPrecondition)
	refused(t, "not an answer", answer("ada", id, "?"), connect.CodeInvalidArgument)
	got, err := get("ada", id)
	if err != nil {
		t.Fatal(err)
	}
	if got.Answer != "" || got.Name != "Laptop" || got.Purpose != "add" || got.EncryptionKey != shared.EncryptionKey {
		t.Errorf("got %v", got)
	}
	if err := answer("ada", id, "YQ"); err != nil {
		t.Fatal(err)
	}
	refused(t, "a second answer", answer("ada", id, "Yg"), connect.CodeFailedPrecondition)
	if got, err := get("ada", id); err != nil || got.Answer != "YQ" {
		t.Errorf("got %v, %v", got, err)
	}

	// The next one takes its place, without the answer.
	next := strings.Repeat("b", 43)
	if err := ask(next); err != nil {
		t.Fatal(err)
	}
	_, err = get("ada", id)
	refused(t, "that was replaced", err, connect.CodeNotFound)
	if got, err := get("ada", next); err != nil || got.Answer != "" {
		t.Errorf("got %v, %v", got, err)
	}
	server.FastForward(passkeyValidity)
	_, err = get("ada", next)
	refused(t, "that expired", err, connect.CodeNotFound)

	for name, r := range map[string]*apiv1.CreatePasskeyRequestRequest{
		"key":     {EncryptionKey: "YQ", Id: id, Purpose: "add", Name: "x"},
		"id":      {EncryptionKey: shared.EncryptionKey, Id: "x", Purpose: "add", Name: "x"},
		"purpose": {EncryptionKey: shared.EncryptionKey, Id: id, Purpose: "pay", Name: "x"},
		"name":    {EncryptionKey: shared.EncryptionKey, Id: id, Purpose: "add", Name: " "},
	} {
		_, err := s.CreatePasskeyRequest(as(t, "ada"), r)
		refused(t, name, err, connect.CodeInvalidArgument)
	}
}
