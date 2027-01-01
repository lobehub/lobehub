package devicetool

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"connectrpc.com/connect"
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/redisdb"
)

// routeTime is as long as a device gateway remembers a call.
const routeTime = 24 * time.Hour

// Routes remembers which way a call went, so that every worker takes the same.
type Routes interface {
	// Get returns the route of a call, or nothing.
	Get(ctx context.Context, turn, dispatch string) (string, error)
	// Swap replaces a route, or sets the first one. It returns the route that
	// counts, which is another one if somebody was faster.
	Swap(ctx context.Context, turn, dispatch, from, to string) (string, error)
}

// SharedRoutes keeps the routes in the Redis that holds the turns.
type SharedRoutes struct {
	Redis      *redis.Client
	Deployment string
}

func (r SharedRoutes) key(turn, dispatch string) string {
	return redisdb.In(redisdb.DeviceRoute, r.Deployment, []string{turn}, dispatch)
}

func (r SharedRoutes) Get(ctx context.Context, turn, dispatch string) (string, error) {
	route, err := r.Redis.Get(ctx, r.key(turn, dispatch)).Result()
	if errors.Is(err, redis.Nil) {
		return "", nil
	}
	return route, err
}

var swapRoute = redis.NewScript(`
local now = redis.call('GET', KEYS[1]) or ''
if now ~= ARGV[1] then return now end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
return ARGV[2]
`)

func (r SharedRoutes) Swap(ctx context.Context, turn, dispatch, from, to string) (string, error) {
	return swapRoute.Run(ctx, r.Redis, []string{r.key(turn, dispatch)}, from, to, routeTime.Milliseconds()).Text()
}

// route is the way of a call: to the host, or to a device through Go.
type route struct {
	Host  bool       `json:"host,omitempty"`
	Owner Enrollment `json:"owner,omitzero"`
	// By names the attempt that may send the call. Any other one must first
	// find out that no device got it, and then put itself here.
	By string `json:"by,omitempty"`
	// Again and Epoch are those of the call.
	Again int    `json:"again,omitempty"`
	Epoch uint64 `json:"epoch,omitempty"`
}

// look reads how far others got with the call.
func (c *call) look(ctx context.Context) (way route, err error) {
	if c.way, err = c.Routes.Get(ctx, c.turn, c.dispatch); err != nil || c.way == "" {
		return way, unavailable("read the route of the call", err)
	}
	return way, json.Unmarshal([]byte(c.way), &way)
}

// take puts the call on a way before anything is sent there. It fails when
// another worker acts on the call too.
func (c *call) take(ctx context.Context, way route) error {
	raw, err := json.Marshal(way)
	if err != nil {
		return err
	}
	now, err := c.Routes.Swap(ctx, c.turn, c.dispatch, c.way, string(raw))
	if err != nil {
		return unavailable("save the route of the call", err)
	}
	if now != string(raw) {
		return connect.NewError(connect.CodeUnavailable, errors.New("another worker took over the call"))
	}
	c.way = now
	return nil
}

func unavailable(what string, err error) error {
	if err == nil {
		return nil
	}
	return connect.NewError(connect.CodeUnavailable, fmt.Errorf("%s: %w", what, err))
}
