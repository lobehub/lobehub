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
	// A string for each user, with the latest challenge. Redis drops it by itself.
	challenges = prefix + "challenge:"
	// A hash for each user: from the public key to its registration.
	registered = prefix + "registered:"
	// A string for each user who chose how the tag of a quantum-resistant key looks.
	tagStyles = prefix + "tag-style:"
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
	DeviceID       string    `json:"deviceId,omitempty"`
	RegisteredAt   time.Time `json:"registeredAt"`
}

// Scripts, because what they check must not change before they write: otherwise
// many requests at once get past the limits.
var (
	take = redis.NewScript(`
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])`)
	put = redis.NewScript(`
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 and redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return 1`)
)

// setChallenge replaces the one before, so that an account cannot pile them up.
func (s store) setChallenge(ctx context.Context, user, challenge string) error {
	return s.redis.Set(ctx, challenges+user, challenge, validity).Err()
}

// takeChallenge tells whether it is the user's challenge. Nobody has it afterwards.
func (s store) takeChallenge(ctx context.Context, user, challenge string) (bool, error) {
	return take.Run(ctx, s.redis, []string{challenges + user}, challenge).Bool()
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

// put adds or updates the key. It returns false when the user has maxKeys others.
func (s store) put(ctx context.Context, user, publicKey string, it registration) (bool, error) {
	value, err := json.Marshal(it)
	if err != nil {
		return false, err
	}
	return put.Run(ctx, s.redis, []string{registered + user}, publicKey, value, maxKeys).Bool()
}

func (s store) remove(ctx context.Context, user, publicKey string) error {
	return s.redis.HDel(ctx, registered+user, publicKey).Err()
}

// tagStyle is empty when the user has not chosen one.
func (s store) tagStyle(ctx context.Context, user string) (string, error) {
	style, err := s.redis.Get(ctx, tagStyles+user).Result()
	if errors.Is(err, redis.Nil) {
		return "", nil
	}
	return style, err
}

func (s store) setTagStyle(ctx context.Context, user, style string) error {
	return s.redis.Set(ctx, tagStyles+user, style, 0).Err()
}
