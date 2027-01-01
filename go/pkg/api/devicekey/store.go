package devicekey

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/redis/go-redis/v9"
)

// Everything is below one prefix, in a Redis that holds other things too. To
// start over, delete the keys that match "device-keys:*". The devices then show
// that they are not registered, and offer to do it again with the key they have.
const (
	prefix = "device-keys:"
	// A string for each challenge, which Redis drops by itself.
	challenges = prefix + "challenge:"
	// A hash for each user: from the public key to its registration.
	registered = prefix + "registered:"
)

type store struct {
	redis *redis.Client
}

// registration is what is kept of a key, as JSON.
type registration struct {
	Name           string    `json:"name"`
	Platform       string    `json:"platform"`
	Level          string    `json:"level"`
	DegradedReason string    `json:"degradedReason,omitempty"`
	RegisteredAt   time.Time `json:"registeredAt"`
}

// The challenge comes first, because it has no colon and always the same length.
func challengeKey(user, challenge string) string { return challenges + challenge + ":" + user }

func (s store) addChallenge(ctx context.Context, user, challenge string) error {
	return s.redis.Set(ctx, challengeKey(user, challenge), 1, validity).Err()
}

// takeChallenge tells whether the user has the challenge. Nobody has it afterwards.
func (s store) takeChallenge(ctx context.Context, user, challenge string) (bool, error) {
	deleted, err := s.redis.Del(ctx, challengeKey(user, challenge)).Result()
	return deleted == 1, err
}

func (s store) keys(ctx context.Context, user string) (map[string]registration, error) {
	fields, err := s.redis.HGetAll(ctx, registered+user).Result()
	if err != nil {
		return nil, err
	}
	keys := make(map[string]registration, len(fields))
	for publicKey, value := range fields {
		var it registration
		if json.Unmarshal([]byte(value), &it) != nil {
			return nil, errors.New("the registration of a device key is not readable")
		}
		keys[publicKey] = it
	}
	return keys, nil
}

func (s store) put(ctx context.Context, user, publicKey string, it registration) error {
	value, err := json.Marshal(it)
	if err != nil {
		return err
	}
	return s.redis.HSet(ctx, registered+user, publicKey, value).Err()
}

func (s store) remove(ctx context.Context, user, publicKey string) error {
	return s.redis.HDel(ctx, registered+user, publicKey).Err()
}
