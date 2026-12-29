// Package durable opens the Redis that execution, scheduling and device dispatch
// share.
package durable

import (
	"context"
	"errors"
	"net"
	"net/url"
	"regexp"
	"time"

	"github.com/redis/go-redis/v9"
)

// Timeout limits one request.
const Timeout = 3 * time.Second

var deploymentID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)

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
