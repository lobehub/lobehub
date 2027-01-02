package devicekey

import (
	"cmp"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/redis/go-redis/v9"
	"google.golang.org/protobuf/types/known/timestamppb"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
)

const (
	wayCode    = "code"
	wayPasskey = "passkey"
	// maxWays is more than anyone has passkeys.
	maxWays = 20
	// maxCredentialID is 1023 bytes in base64url, the most that WebAuthn allows.
	maxCredentialID = 1364
	// maxAuth is far more than either way sends.
	maxAuth = 128
)

// credentialID is in base64url.
var credentialID = regexp.MustCompile(`^[\w-]+$`)

// way is what is kept of a way to recover the master key, as JSON.
type way struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	// Of something random that is too long to be guessed, so a plain hash is enough,
	// and attempts need no limit.
	AuthHash  string    `json:"authHash"`
	Sealed    string    `json:"sealed"`
	SealedBy  string    `json:"sealedBy"`
	Signature string    `json:"signature"`
	CreatedAt time.Time `json:"createdAt"`
}

func parseWay(value string) (way, error) {
	var it way
	if json.Unmarshal([]byte(value), &it) != nil {
		return way{}, errors.New("a way to recover a master key is not readable")
	}
	return it, nil
}

// fieldOf is where a way to recover the master key is kept.
func fieldOf(kind, id string) (string, error) {
	if kind == wayCode && id == wayCode || kind == wayPasskey && len(id) <= maxCredentialID && credentialID.MatchString(id) {
		return wayField + kind + ":" + id, nil
	}
	return "", invalid("kind and id are not of a recovery code or a passkey")
}

func methods(ways map[string]way) []*apiv1.MasterKeyRecoveryMethod {
	var out []*apiv1.MasterKeyRecoveryMethod
	for _, it := range ways {
		out = append(out, &apiv1.MasterKeyRecoveryMethod{Kind: it.Kind, Id: it.ID, Name: it.Name, CreatedAt: timestamppb.New(it.CreatedAt)})
	}
	slices.SortFunc(out, func(a, b *apiv1.MasterKeyRecoveryMethod) int {
		return cmp.Or(a.CreatedAt.AsTime().Compare(b.CreatedAt.AsTime()), cmp.Compare(a.Id, b.Id))
	})
	return out
}

func (s *Service) AddMasterKeyRecovery(ctx context.Context, r *apiv1.AddMasterKeyRecoveryRequest) (*apiv1.AddMasterKeyRecoveryResponse, error) {
	it := r.GetRecovery()
	if !masterKeyName.MatchString(it.GetMasterKeyId()) {
		return nil, invalid("master_key_id is not the id of a master key")
	}
	field, err := fieldOf(it.Kind, it.Id)
	if err != nil {
		return nil, err
	}
	if hash, err := encoding.DecodeString(it.AuthHash); err != nil || len(hash) != sha256.Size {
		return nil, invalid("auth_hash is not a hash")
	}
	sealed, err := encoding.DecodeString(it.Sealed)
	if err != nil || len(sealed) != sealedWithSecretSize {
		return nil, invalid("sealed is not an encrypted master key")
	}
	name := strings.TrimSpace(it.Name)
	if name != "" && !validName(name) {
		return nil, errName
	}
	maker, err := parsePublicKey(it.SealedBy)
	if err != nil {
		return nil, invalid("sealed_by is not a device key")
	}
	user := identity.Of(ctx).UserID
	payload := frame([]byte(user), []byte(it.MasterKeyId), []byte(it.Kind), []byte(it.Id), []byte(it.AuthHash), sealed)
	if !signed(maker, recovering, payload, it.Signature) {
		return nil, invalid("the signature is not of sealed_by for this recovery")
	}
	err = s.store.keepWay(ctx, user, it.MasterKeyId, field, way{
		Kind: it.Kind, ID: it.Id, Name: name, AuthHash: it.AuthHash, Sealed: it.Sealed, SealedBy: it.SealedBy,
		Signature: it.Signature, CreatedAt: s.now().UTC(),
	})
	if err != nil {
		return nil, err
	}
	return &apiv1.AddMasterKeyRecoveryResponse{}, nil
}

func (s *Service) OpenMasterKeyRecovery(ctx context.Context, r *apiv1.OpenMasterKeyRecoveryRequest) (*apiv1.OpenMasterKeyRecoveryResponse, error) {
	field, err := fieldOf(r.Kind, r.Id)
	if err != nil {
		return nil, err
	}
	if r.Auth == "" || len(r.Auth) > maxAuth {
		return nil, invalid("auth is missing or too long")
	}
	id, it, err := s.store.way(ctx, identity.Of(ctx).UserID, field)
	if err != nil {
		return nil, err
	}
	hash := sha256.Sum256([]byte(r.Auth))
	if subtle.ConstantTimeCompare([]byte(encoding.EncodeToString(hash[:])), []byte(it.AuthHash)) != 1 {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("auth is not the one this was kept with"))
	}
	return &apiv1.OpenMasterKeyRecoveryResponse{MasterKeyId: id, Sealed: it.Sealed}, nil
}

func (s *Service) RemoveMasterKeyRecovery(ctx context.Context, r *apiv1.RemoveMasterKeyRecoveryRequest) (*apiv1.RemoveMasterKeyRecoveryResponse, error) {
	field, err := fieldOf(r.Kind, r.Id)
	if err != nil {
		return nil, err
	}
	// It takes the master key along when nothing else can open it, as with a device.
	if err := s.store.withdraw(ctx, identity.Of(ctx).UserID, field); err != nil {
		return nil, err
	}
	return &apiv1.RemoveMasterKeyRecoveryResponse{}, nil
}

// keepWay replaces what was kept for the same way.
func (s store) keepWay(ctx context.Context, user, id, field string, it way) error {
	value, err := json.Marshal(it)
	if err != nil {
		return err
	}
	result, err := keep.Run(ctx, s.redis, []string{masterKeys + user}, id, it.SealedBy, field, value, wayField, maxWays).Text()
	switch {
	case err != nil:
		return err
	case result == "gone":
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("the device does not have the master key of the account"))
	case result == "full":
		return connect.NewError(connect.CodeResourceExhausted, errors.New("the account has too many ways to recover the master key, remove one first"))
	}
	return nil
}

// way also returns the id of the master key it was kept for.
func (s store) way(ctx context.Context, user, field string) (string, way, error) {
	values, err := s.redis.HMGet(ctx, masterKeys+user, masterKeyID, field).Result()
	if err != nil {
		return "", way{}, err
	}
	id, _ := values[0].(string)
	value, there := values[1].(string)
	if !there {
		return "", way{}, connect.NewError(connect.CodeNotFound, errors.New("the account has no such way to recover the master key"))
	}
	it, err := parseWay(value)
	return id, it, err
}

// What follows passes a request for a passkey from an app to a page in the browser,
// and the answer back. Both are signed in to the same account. What the passkey
// derived is encrypted for the app, so this service cannot read it.

const (
	// passkeyValidity is enough to sign in to the website in between.
	passkeyValidity = 10 * time.Minute
	// maxAnswer has room for the longest credential id.
	maxAnswer = 4096
)

var (
	// passkeyRequestID is a SHA-256 in base64url.
	passkeyRequestID = regexp.MustCompile(`^[\w-]{43}$`)
	passkeyPurposes  = map[string]bool{"add": true, "recover": true}
	errNoRequest     = connect.NewError(connect.CodeNotFound, errors.New("the request has expired, was replaced, or is of another account"))
)

// passkeyRequest is what is kept of a request, as JSON.
type passkeyRequest struct {
	EncryptionKey string `json:"encryptionKey"`
	Purpose       string `json:"purpose"`
	Name          string `json:"name"`
}

func (s *Service) CreatePasskeyRequest(ctx context.Context, r *apiv1.CreatePasskeyRequestRequest) (*apiv1.CreatePasskeyRequestResponse, error) {
	if _, ok := parseEncryptionKey(r.EncryptionKey); !ok {
		return nil, invalid("encryption_key is not an encryption key")
	}
	if !passkeyRequestID.MatchString(r.Id) {
		return nil, invalid("id is not a hash")
	}
	if !passkeyPurposes[r.Purpose] {
		return nil, invalid("purpose is neither add nor recover")
	}
	name := strings.TrimSpace(r.Name)
	if !validName(name) {
		return nil, errName
	}
	value, err := json.Marshal(passkeyRequest{EncryptionKey: r.EncryptionKey, Purpose: r.Purpose, Name: name})
	if err != nil {
		return nil, err
	}
	key := passkeyRequests + identity.Of(ctx).UserID
	if err := ask.Run(ctx, s.store.redis, []string{key}, r.Id, value, passkeyValidity.Milliseconds()).Err(); err != nil {
		return nil, err
	}
	return &apiv1.CreatePasskeyRequestResponse{}, nil
}

func (s *Service) GetPasskeyRequest(ctx context.Context, r *apiv1.GetPasskeyRequestRequest) (*apiv1.GetPasskeyRequestResponse, error) {
	fields, err := s.store.redis.HGetAll(ctx, passkeyRequests+identity.Of(ctx).UserID).Result()
	if err != nil {
		return nil, err
	}
	if r.Id == "" || fields["id"] != r.Id {
		return nil, errNoRequest
	}
	var it passkeyRequest
	if json.Unmarshal([]byte(fields["request"]), &it) != nil {
		return nil, errors.New("a request for a passkey is not readable")
	}
	return &apiv1.GetPasskeyRequestResponse{
		EncryptionKey: it.EncryptionKey, Purpose: it.Purpose, Name: it.Name, Answer: fields["answer"],
	}, nil
}

func (s *Service) AnswerPasskeyRequest(ctx context.Context, r *apiv1.AnswerPasskeyRequestRequest) (*apiv1.AnswerPasskeyRequestResponse, error) {
	if raw, err := encoding.DecodeString(r.Answer); err != nil || len(raw) == 0 || len(r.Answer) > maxAnswer {
		return nil, invalid("answer is not an encrypted answer")
	}
	key := passkeyRequests + identity.Of(ctx).UserID
	// The first answer stays. Redis returns 0 as well when there is no such request.
	answered, err := answer.Run(ctx, s.store.redis, []string{key}, r.Id, r.Answer).Bool()
	if err != nil && !errors.Is(err, redis.Nil) {
		return nil, err
	}
	if !answered {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("the request was answered or is gone"))
	}
	return &apiv1.AnswerPasskeyRequestResponse{}, nil
}
