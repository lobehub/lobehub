package devicekey

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"connectrpc.com/connect"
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
	// A hash for each user who has a master key: its id, and from the public key of
	// each device that can open it to the share for that device. The keys are apart
	// from the registrations, so that one script only ever needs one Redis key.
	masterKeys = prefix + "master-key:"
	// A string for each user who chose how the tag of a quantum-resistant key looks.
	tagStyles = prefix + "tag-style:"
)

var errNotRegistered = connect.NewError(connect.CodeFailedPrecondition, errors.New("the device is not registered"))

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
	EncryptionKey  string    `json:"encryptionKey,omitempty"`
	// By the key that is registered.
	EncryptionKeySignature string `json:"encryptionKeySignature,omitempty"`
}

// share is what is kept of a share of the master key, as JSON.
type share struct {
	Sealed    string `json:"sealed"`
	SealedBy  string `json:"sealedBy"`
	Signature string `json:"signature"`
}

// masterKeyID is the field with the id. It is no public key, so it is in no share's way.
const masterKeyID = "id"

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
	create = redis.NewScript(`
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'id', ARGV[1], ARGV[2], ARGV[3])
return 1`)
	give = redis.NewScript(`
if redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], ARGV[2], ARGV[3])
return 1`)
	// A master key that no device can open is no use, and would be in the way of a new one.
	withdraw = redis.NewScript(`
redis.call('HDEL', KEYS[1], ARGV[1])
if redis.call('HLEN', KEYS[1]) == 1 then redis.call('DEL', KEYS[1]) end
return 1`)
	drop = redis.NewScript(`
if redis.call('HGET', KEYS[1], 'id') == ARGV[1] then redis.call('DEL', KEYS[1]) end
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

// remove takes the master key from the device first. If the rest fails, the device is
// still listed, and removing it can be repeated. It does so again at the end, for a
// share that came in between. One that comes even later finds no device, see write.
func (s store) remove(ctx context.Context, user, publicKey string) error {
	if err := s.withdraw(ctx, user, publicKey); err != nil {
		return err
	}
	if err := s.redis.HDel(ctx, registered+user, publicKey).Err(); err != nil {
		return err
	}
	return s.withdraw(ctx, user, publicKey)
}

func (s store) withdraw(ctx context.Context, user, publicKey string) error {
	return withdraw.Run(ctx, s.redis, []string{masterKeys + user}, publicKey).Err()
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

// masterKey returns the id and the shares by the public key of their device, or
// nothing when the user has no master key.
func (s store) masterKey(ctx context.Context, user string) (string, map[string]share, error) {
	fields, err := s.redis.HGetAll(ctx, masterKeys+user).Result()
	if err != nil {
		return "", nil, err
	}
	shares := make(map[string]share, len(fields))
	for publicKey, value := range fields {
		if publicKey == masterKeyID {
			continue
		}
		var it share
		if json.Unmarshal([]byte(value), &it) != nil {
			return "", nil, errors.New("a share of a master key is not readable")
		}
		shares[publicKey] = it
	}
	return fields[masterKeyID], shares, nil
}

// createMasterKey returns false when the user has one.
func (s store) createMasterKey(ctx context.Context, user, id, publicKey string, it share) (bool, error) {
	return s.write(ctx, create, user, id, publicKey, it)
}

// shareMasterKey returns false when the user has no master key with this id.
func (s store) shareMasterKey(ctx context.Context, user, id, publicKey string, it share) (bool, error) {
	return s.write(ctx, give, user, id, publicKey, it)
}

func (s store) write(ctx context.Context, script *redis.Script, user, id, publicKey string, it share) (bool, error) {
	value, err := json.Marshal(it)
	if err != nil {
		return false, err
	}
	written, err := script.Run(ctx, s.redis, []string{masterKeys + user}, id, publicKey, value).Bool()
	if err != nil || !written {
		return false, err
	}
	// The device may have been removed since it was checked. Its share would stay for
	// good, and with it a master key that no device can open.
	there, err := s.redis.HExists(ctx, registered+user, publicKey).Result()
	if err != nil {
		return false, err
	}
	if !there {
		if err := s.withdraw(ctx, user, publicKey); err != nil {
			return false, err
		}
		return false, errNotRegistered
	}
	return true, nil
}

func (s store) removeMasterKey(ctx context.Context, user, id string) error {
	return drop.Run(ctx, s.redis, []string{masterKeys + user}, id).Err()
}
