// Package devicekey keeps the public keys of devices that were added for enhanced
// account security. packages/device-key makes the keys and signs with them.
//
// It has no counterpart in tRPC. It only needs to know who sent a request, so that
// it can move to a service of its own.
package devicekey

import (
	"context"
	"crypto/rand"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/types/known/timestamppb"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/store/db"
)

const (
	challengeBytes = 32
	// validity is enough for a person to unlock a keyring in between.
	validity = 5 * time.Minute
	maxName  = 255
	// levelHardware is the one that needs no reason.
	levelHardware = "hardware"
)

var (
	levels = map[string]bool{levelHardware: true, "system": true, "file": true}
	// A new platform or reason needs no new version of this service.
	platform = regexp.MustCompile(`^[a-z0-9-]{1,20}$`)
	reason   = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)
)

// Service implements DeviceKeyService.
type Service struct {
	queries *db.Queries
}

func New(pool *pgxpool.Pool) *Service {
	return &Service{queries: db.New(pool)}
}

func (s *Service) CreateDeviceKeyChallenge(ctx context.Context, _ *apiv1.CreateDeviceKeyChallengeRequest) (*apiv1.CreateDeviceKeyChallengeResponse, error) {
	user := identity.Of(ctx).UserID
	if err := s.queries.DeleteExpiredChallenges(ctx, user); err != nil {
		return nil, err
	}
	random := make([]byte, challengeBytes)
	_, _ = rand.Read(random) // never fails
	challenge := encoding.EncodeToString(random)
	err := s.queries.CreateChallenge(ctx, db.CreateChallengeParams{UserID: user, Challenge: challenge, Seconds: validity.Seconds()})
	if err != nil {
		return nil, err
	}
	return &apiv1.CreateDeviceKeyChallengeResponse{Challenge: challenge}, nil
}

func (s *Service) RegisterDeviceKey(ctx context.Context, r *apiv1.RegisterDeviceKeyRequest) (*apiv1.RegisterDeviceKeyResponse, error) {
	key, err := parsePublicKey(r.PublicKey)
	if err != nil {
		return nil, invalid("public_key is not a point on P-256")
	}
	challenge, err := encoding.DecodeString(r.Challenge)
	if err != nil || len(challenge) != challengeBytes {
		return nil, invalid("challenge is not one of this service")
	}
	why, err := describe(r)
	if err != nil {
		return nil, err
	}
	if !signed(key, registering, challenge, r.Signature) {
		return nil, invalid("the signature is not of this key for this challenge")
	}
	row, err := s.queries.RegisterDeviceKey(ctx, db.RegisterDeviceKeyParams{
		Challenge: r.Challenge, UserID: identity.Of(ctx).UserID,
		Algorithm: algorithm, PublicKey: r.PublicKey,
		Name: strings.TrimSpace(r.Name), Platform: r.Platform, Level: r.Level, DegradedReason: why,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("the challenge has expired or was used, ask for another"))
	}
	if err != nil {
		return nil, err
	}
	return &apiv1.RegisterDeviceKeyResponse{Key: toKey(db.ListDeviceKeysRow(row))}, nil
}

func (s *Service) ListDeviceKeys(ctx context.Context, _ *apiv1.ListDeviceKeysRequest) (*apiv1.ListDeviceKeysResponse, error) {
	rows, err := s.queries.ListDeviceKeys(ctx, identity.Of(ctx).UserID)
	if err != nil {
		return nil, err
	}
	out := &apiv1.ListDeviceKeysResponse{}
	for _, row := range rows {
		out.Keys = append(out.Keys, toKey(row))
	}
	return out, nil
}

func (s *Service) RemoveDeviceKey(ctx context.Context, r *apiv1.RemoveDeviceKeyRequest) (*apiv1.RemoveDeviceKeyResponse, error) {
	if r.PublicKey == "" {
		return nil, invalid("public_key is missing")
	}
	err := s.queries.RemoveDeviceKey(ctx, db.RemoveDeviceKeyParams{UserID: identity.Of(ctx).UserID, PublicKey: r.PublicKey})
	if err != nil {
		return nil, err
	}
	return &apiv1.RemoveDeviceKeyResponse{}, nil
}

// describe checks what the device says about itself, as far as that is possible,
// and returns the reason for a level below hardware.
func describe(r *apiv1.RegisterDeviceKeyRequest) (*string, error) {
	name := strings.TrimSpace(r.Name)
	switch {
	case name == "" || utf8.RuneCountInString(name) > maxName || strings.ContainsRune(name, 0):
		return nil, invalid("name has to have 1 to 255 characters")
	case !platform.MatchString(r.Platform):
		return nil, invalid("platform is not a name such as darwin")
	case !levels[r.Level]:
		return nil, invalid("level is none of hardware, system and file")
	case r.DegradedReason == "":
		return nil, nil
	case r.Level == levelHardware || !reason.MatchString(r.DegradedReason):
		return nil, invalid("degraded_reason does not fit")
	}
	return &r.DegradedReason, nil
}

func invalid(what string) error {
	return connect.NewError(connect.CodeInvalidArgument, errors.New(what))
}

func toKey(row db.ListDeviceKeysRow) *apiv1.DeviceKey {
	key := &apiv1.DeviceKey{
		PublicKey: row.PublicKey, Name: row.Name, Platform: row.Platform, Level: row.Level,
		RegisteredAt: timestamppb.New(row.CreatedAt),
	}
	if row.DegradedReason != nil {
		key.DegradedReason = *row.DegradedReason
	}
	return key
}
