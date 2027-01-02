// Package devicekey keeps the public keys of devices that were added for enhanced
// account security. packages/device-key makes the keys and signs with them.
//
// They are in Redis and not in the database as long as the feature is tried out:
// then there is no table to migrate, and all of it can be thrown away. See store.go.
//
// It has no counterpart in tRPC. It only needs to know who sent a request, so that
// it can move to a service of its own.
package devicekey

import (
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/redis/go-redis/v9"
	"google.golang.org/protobuf/types/known/timestamppb"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/api/v1/apiv1connect"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
)

const (
	challengeBytes = 32
	// validity is enough for a person to unlock a keyring in between.
	validity = 5 * time.Minute
	maxName  = 255
	// maxKeys keeps one account from filling a Redis that holds other things too.
	maxKeys = 100
	// levelHardware is the one that needs no reason.
	levelHardware = "hardware"
)

var (
	levels = map[string]bool{levelHardware: true, "system": true, "file": true}
	// A new platform or reason needs no new version of this service.
	platform = regexp.MustCompile(`^[a-z0-9-]{1,20}$`)
	reason   = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)
	// The apps know the styles; a new one needs no new version of this service.
	tagStyle = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)
	// A hash or a UUID, in a column of 64 characters.
	deviceID = regexp.MustCompile(`^[a-zA-Z0-9-]{1,64}$`)
)

// Service implements DeviceKeyService.
type Service struct {
	store store
	now   func() time.Time
}

// New keeps the keys in client. Without one, every method says that it is not
// offered here.
func New(client *redis.Client, now func() time.Time) apiv1connect.DeviceKeyServiceHandler {
	if client == nil {
		return apiv1connect.UnimplementedDeviceKeyServiceHandler{}
	}
	return &Service{store: store{client}, now: now}
}

func (s *Service) CreateDeviceKeyChallenge(ctx context.Context, _ *apiv1.CreateDeviceKeyChallengeRequest) (*apiv1.CreateDeviceKeyChallengeResponse, error) {
	random := make([]byte, challengeBytes)
	_, _ = rand.Read(random) // never fails
	challenge := encoding.EncodeToString(random)
	if err := s.store.setChallenge(ctx, identity.Of(ctx).UserID, challenge); err != nil {
		return nil, err
	}
	return &apiv1.CreateDeviceKeyChallengeResponse{Challenge: challenge}, nil
}

func (s *Service) RegisterDeviceKey(ctx context.Context, r *apiv1.RegisterDeviceKeyRequest) (*apiv1.RegisterDeviceKeyResponse, error) {
	key, err := parsePublicKey(r.PublicKey)
	if err != nil {
		return nil, invalid("public_key is neither a point on P-256 nor an ML-DSA-65 key")
	}
	challenge, err := encoding.DecodeString(r.Challenge)
	if err != nil || len(challenge) != challengeBytes {
		return nil, invalid("challenge is not one of this service")
	}
	if err := describe(r); err != nil {
		return nil, err
	}
	if !signed(key, registering, challenge, r.Signature) {
		return nil, invalid("the signature is not of this key for this challenge")
	}
	user := identity.Of(ctx).UserID
	if (r.EncryptionKey != "" || r.EncryptionKeySignature != "") && !encryptionKeyOf(key, r.EncryptionKey, r.EncryptionKeySignature) {
		return nil, invalid("encryption_key is not one that this key vouches for")
	}
	known, err := s.store.takeChallenge(ctx, user, r.Challenge)
	if err != nil {
		return nil, err
	}
	if !known {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("the challenge has expired or was used, ask for another"))
	}
	keys, err := s.store.keys(ctx, user)
	if err != nil {
		return nil, err
	}
	it := registration{
		Name: strings.TrimSpace(r.Name), Platform: r.Platform, Level: r.Level, DegradedReason: r.DegradedReason,
		DeviceID: r.DeviceId, RegisteredAt: s.now().UTC(),
		EncryptionKey: r.EncryptionKey, EncryptionKeySignature: r.EncryptionKeySignature,
	}
	if before, again := keys[r.PublicKey]; again {
		it.RegisteredAt = before.RegisteredAt
		// An older app on the same computer does not send these.
		it.DeviceID = cmp.Or(it.DeviceID, before.DeviceID)
		if it.EncryptionKey == "" {
			it.EncryptionKey, it.EncryptionKeySignature = before.EncryptionKey, before.EncryptionKeySignature
		}
	}
	kept, err := s.store.put(ctx, user, r.PublicKey, it)
	if err != nil {
		return nil, err
	}
	if !kept {
		return nil, connect.NewError(connect.CodeResourceExhausted, errors.New("the account has too many device keys, remove one first"))
	}
	return &apiv1.RegisterDeviceKeyResponse{Key: it.key(r.PublicKey)}, nil
}

func (s *Service) ListDeviceKeys(ctx context.Context, _ *apiv1.ListDeviceKeysRequest) (*apiv1.ListDeviceKeysResponse, error) {
	keys, err := s.store.keys(ctx, identity.Of(ctx).UserID)
	if err != nil {
		return nil, err
	}
	out := &apiv1.ListDeviceKeysResponse{}
	for publicKey, it := range keys {
		out.Keys = append(out.Keys, it.key(publicKey))
	}
	slices.SortFunc(out.Keys, func(a, b *apiv1.DeviceKey) int {
		return cmp.Or(a.RegisteredAt.AsTime().Compare(b.RegisteredAt.AsTime()), cmp.Compare(a.PublicKey, b.PublicKey))
	})
	return out, nil
}

func (s *Service) RemoveDeviceKey(ctx context.Context, r *apiv1.RemoveDeviceKeyRequest) (*apiv1.RemoveDeviceKeyResponse, error) {
	if r.PublicKey == "" {
		return nil, invalid("public_key is missing")
	}
	if err := s.store.remove(ctx, identity.Of(ctx).UserID, r.PublicKey); err != nil {
		return nil, err
	}
	return &apiv1.RemoveDeviceKeyResponse{}, nil
}

func (s *Service) GetQuantumTagStyle(ctx context.Context, _ *apiv1.GetQuantumTagStyleRequest) (*apiv1.GetQuantumTagStyleResponse, error) {
	style, err := s.store.tagStyle(ctx, identity.Of(ctx).UserID)
	if err != nil {
		return nil, err
	}
	return &apiv1.GetQuantumTagStyleResponse{Style: style}, nil
}

func (s *Service) SetQuantumTagStyle(ctx context.Context, r *apiv1.SetQuantumTagStyleRequest) (*apiv1.SetQuantumTagStyleResponse, error) {
	if !tagStyle.MatchString(r.Style) {
		return nil, invalid("style is not a name such as black-gold")
	}
	if err := s.store.setTagStyle(ctx, identity.Of(ctx).UserID, r.Style); err != nil {
		return nil, err
	}
	return &apiv1.SetQuantumTagStyleResponse{}, nil
}

var errName = invalid("name has to have 1 to 255 characters")

func validName(name string) bool {
	return name != "" && utf8.RuneCountInString(name) <= maxName && !strings.ContainsRune(name, 0)
}

// describe checks what the device says about itself, as far as that is possible.
func describe(r *apiv1.RegisterDeviceKeyRequest) error {
	name := strings.TrimSpace(r.Name)
	switch {
	case !validName(name):
		return errName
	case !platform.MatchString(r.Platform):
		return invalid("platform is not a name such as darwin")
	case !levels[r.Level]:
		return invalid("level is none of hardware, system and file")
	case r.DeviceId != "" && !deviceID.MatchString(r.DeviceId):
		return invalid("device_id is not the id of a device")
	case r.DegradedReason == "":
		return nil
	case r.Level == levelHardware || !reason.MatchString(r.DegradedReason):
		return invalid("degraded_reason does not fit")
	}
	return nil
}

func invalid(what string) error {
	return connect.NewError(connect.CodeInvalidArgument, errors.New(what))
}

func (it registration) key(publicKey string) *apiv1.DeviceKey {
	return &apiv1.DeviceKey{
		PublicKey: publicKey, Name: it.Name, Platform: it.Platform, Level: it.Level,
		DegradedReason: it.DegradedReason, DeviceId: it.DeviceID, RegisteredAt: timestamppb.New(it.RegisteredAt),
		EncryptionKey: it.EncryptionKey, EncryptionKeySignature: it.EncryptionKeySignature,
	}
}
