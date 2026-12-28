// Package durable shares the Redis endpoint policy and hash slot layout between
// execution, scheduling and device dispatch. Session discovery and stream tails
// are disposable and have separate configuration.
package durable

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/keys"
)

const (
	Partitions = 16
	Timeout    = 3 * time.Second
)

var deploymentID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)

func digest(s string) string {
	hash := sha256.Sum256([]byte(s))
	return hex.EncodeToString(hash[:])
}

func Partition(id string) int { return int(sha256.Sum256([]byte(id))[0]) % Partitions }

// Include the deployment in the hash tag so identical Turn IDs in separate
// installations never share an index. A partition's due set and Turn keys
// can be updated atomically without cross-slot access.
func Prefix(deployment string, partition int) string {
	return keys.Exec + "{" + digest(deployment) + ":" + strconv.Itoa(partition) + "}:"
}

func TurnKey(deployment, turn string) string {
	return Prefix(deployment, Partition(turn)) + "turn:" + digest(turn)
}

func Open(endpoint, deployment string, concurrency int) (*redis.Client, error) {
	if !deploymentID.MatchString(deployment) {
		return nil, errors.New("durable Redis requires a deployment ID")
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" || u.RawQuery != "" || u.Fragment != "" ||
		u.Scheme != "rediss" && (u.Scheme != "redis" || u.Hostname() != "localhost" && !net.ParseIP(u.Hostname()).IsLoopback()) {
		return nil, errors.New("durable Redis requires rediss or loopback")
	}
	opt, err := redis.ParseURL(endpoint)
	if err != nil {
		return nil, errors.New("invalid durable Redis endpoint")
	}
	// Retrying a command with an uncertain response is an application decision.
	opt.MaxRetries = -1
	opt.PoolSize = min(64, concurrency+4)
	opt.MaxActiveConns = opt.PoolSize
	// go-redis otherwise creates a second, independently sized pipeline
	// pool. Keep batched and single requests inside the same socket budget.
	opt.PipelinePoolSize = -1
	// Each new connection costs a TLS handshake and a login. Those not used for
	// ConnMaxIdleTime are closed.
	opt.MaxIdleConns = opt.PoolSize
	opt.ConnMaxIdleTime = time.Minute
	opt.ContextTimeoutEnabled = true
	opt.DialTimeout = Timeout
	opt.ReadTimeout = Timeout
	opt.WriteTimeout = Timeout
	opt.PoolTimeout = Timeout
	db := redis.NewClient(opt)
	ctx, cancel := context.WithTimeout(context.Background(), Timeout)
	defer cancel()
	if db.Ping(ctx).Err() != nil {
		db.Close()
		return nil, errors.New("durable Redis unavailable")
	}
	return db, nil
}
