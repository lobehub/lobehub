package device

import (
	"context"
	"encoding/json"
	"log/slog"
	"strconv"

	"github.com/coder/websocket"
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/keys"
)

// The route contains no raw device ID, bearer token, result or arguments.
// Durable Redis owns session and route fences even if discovery disappears.
type location struct {
	Version      uint64
	Hub          string
	Epoch        uint64
	Capabilities string
	Channel      string `json:",omitempty"`
}

// A device has one hash. Each connection has a field with its location and
// another one with the end of its lease.
const connected = redisNow + `
local function live(field)
  return tonumber(redis.call('HGET', KEYS[1], field .. ':until') or '0') > now
end
local function each(visit)
  for _, field in ipairs(redis.call('HKEYS', KEYS[1])) do
    if string.sub(field, -6) ~= ':until' then visit(field, redis.call('HGET', KEYS[1], field)) end
  end
end
`

var claimRoute = redis.NewScript(connected + `
local newer = false
-- What it replaces is told by the caller: here a channel would have to be in the
-- slot of the device as well.
each(function(field, raw)
  if not live(field) then redis.call('HDEL', KEYS[1], field, field .. ':until')
  elseif cjson.decode(raw).Version > tonumber(ARGV[4]) then newer = true end
end)
if newer then return {} end
local current = redis.call('HGET', KEYS[1], ARGV[5])
local replaced = {'', ''}
if current then
  local old = cjson.decode(current)
  if old.Epoch >= tonumber(ARGV[2]) then return {} end
  replaced = {old.Hub, string.format('%.0f', old.Epoch)}
end
redis.call('HSET', KEYS[1], ARGV[5], ARGV[1], ARGV[5] .. ':until', now + tonumber(ARGV[3]))
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return replaced`)

// maintain checks a connection, and renews its lease when it gets one.
var maintain = redis.NewScript(connected + `
if redis.call('HGET', KEYS[1], ARGV[1]) ~= ARGV[2] or not live(ARGV[1]) then return 0 end
if ARGV[3] ~= '0' then
  redis.call('HSET', KEYS[1], ARGV[1] .. ':until', now + tonumber(ARGV[3]))
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
end
return 1`)

var listRoutes = redis.NewScript(connected + `
local out = {}
each(function(field, raw) if live(field) then out[#out + 1] = raw end end)
return out`)

var release = redis.NewScript(`
if ARGV[2] ~= '' then
  if redis.call('HGET', KEYS[1], ARGV[2]) ~= ARGV[1] then return 0 end
  return redis.call('HDEL', KEYS[1], ARGV[2], ARGV[2] .. ':until')
end
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])`)

func routeID(t Target) string                { return digest(indexKey(t, "")) }
func (c *replicas) routeKey(t Target) string { return deviceKeys{c.cfg.Deployment, t}.of("routes") }

// alias finds the gateway that has a session or a terminal. Whoever knows the ID
// of a session can use it, so no name shows it.
func (c *replicas) alias(kind, id string) string {
	return keys.Of(keys.Device, c.cfg.Deployment, kind, digest([]byte(id)))
}

// kicks is the channel of a gateway without its ID.
func (c *replicas) kicks() string { return keys.Of(keys.Device, c.cfg.Deployment, "replace") + ":" }

// kick is what tells a gateway that a session lost its place.
func (c *replicas) kick(s *session) string {
	return routeID(s.Target) + ":" + strconv.FormatUint(s.SessionEpoch, 10)
}
func (c *replicas) field(s *session) string { return digest([]byte(s.link.ID)) }
func (c *replicas) location(s *session) string {
	raw, _ := json.Marshal(location{s.RouteVersion, c.cfg.InstanceID, s.SessionEpoch, s.CapabilitiesHash, s.link.Channel})
	return string(raw)
}

// resolve finds the connection with an epoch, or without such a one the
// connection that gets the next call of these kinds.
func (c *replicas) resolve(parent context.Context, t Target, epoch uint64, kinds ...string) (location, error) {
	ctx, stop := context.WithTimeout(parent, routeTimeout)
	defer stop()
	var best location
	all, err := listRoutes.Run(ctx, c.cfg.DB, []string{c.routeKey(t)}).StringSlice()
	if err != nil {
		return best, errRouting
	}
	for _, raw := range all {
		var next location
		if json.Unmarshal([]byte(raw), &next) != nil || next.Epoch == 0 {
			return location{}, errRouting
		}
		if next.Epoch == epoch {
			best = next
			break
		}
		if serves(next.Channel, kinds) && (best.Epoch == 0 || next.before(best)) {
			best = next
		}
	}
	if best.Epoch != 0 && c.members[best.Hub] == nil {
		return location{}, errRouting
	}
	return best, nil
}

// before orders like connections.best. During a cutover the connections that
// already moved to the next gateways come first.
func (l location) before(other location) bool {
	if l.Version != other.Version {
		return l.Version > other.Version
	}
	if a, b := rank(l.Channel), rank(other.Channel); a != b {
		return a < b
	}
	return l.Epoch > other.Epoch
}

func (c *replicas) take(s *session) error {
	ctx, stop := context.WithTimeout(s.ctx, routeTimeout)
	defer stop()
	key := c.routeKey(s.Target)
	replaced, err := claimRoute.Run(ctx, c.cfg.DB, []string{key}, c.location(s), s.SessionEpoch, lease.Milliseconds(), s.RouteVersion, c.field(s)).StringSlice()
	if err != nil || len(replaced) != 2 {
		return errRouting
	}
	if replaced[0] != "" {
		c.tell(ctx, s.Target, replaced[0], replaced[1])
	}
	if s.socket == nil {
		if err = c.cfg.DB.Set(ctx, c.alias("session", s.id), c.cfg.InstanceID, lease).Err(); err != nil {
			c.leave(s)
			return errRouting
		}
	}
	return nil
}

// tell ends a connection of another gateway whose place was taken. Without this
// it finds out when it renews its lease. The place is taken already, so a gateway
// that stops still tells.
func (c *replicas) tell(parent context.Context, t Target, hub, epoch string) {
	ctx, stop := context.WithTimeout(context.WithoutCancel(parent), routeTimeout)
	defer stop()
	if err := c.cfg.DB.Publish(ctx, c.kicks()+hub, routeID(t)+":"+epoch).Err(); err != nil {
		c.unheard.Add(1)
		slog.Warn("cannot tell a gateway that a device connected again", "gateway", hub, "error", err)
	}
}

func (h *Hub) current(s *session, renew bool) bool {
	if s == nil || s.ctx.Err() != nil || !h.sessionCurrent(s, renew) {
		return false
	}
	c := h.replicas
	if c == nil {
		return true
	}
	ctx, stop := context.WithTimeout(s.ctx, routeTimeout)
	defer stop()
	var ttl int64
	if renew {
		ttl = lease.Milliseconds()
	}
	matched, err := maintain.Run(ctx, c.cfg.DB, []string{c.routeKey(s.Target)}, c.field(s), c.location(s), ttl).Int()
	if err != nil || matched != 1 {
		return false
	}
	if !renew {
		return true
	}
	if s.socket == nil {
		ok, err := c.cfg.DB.PExpire(ctx, c.alias("session", s.id), lease).Result()
		if err != nil || !ok {
			return false
		}
	}
	return true
}

func (c *replicas) leave(s *session) {
	c.clean(cleanup{c.routeKey(s.Target), c.field(s), c.location(s)})
}
func (c *replicas) discard(key, value string) { c.clean(cleanup{key: key, value: value}) }
func (c *replicas) clean(x cleanup) {
	select {
	case c.cleanup <- x:
	default: // All records still expire, even during a shutdown surge.
	}
}
func (c *replicas) delete(parent context.Context, x cleanup) {
	ctx, stop := context.WithTimeout(parent, routeTimeout)
	defer stop()
	_ = release.Run(ctx, c.cfg.DB, []string{x.key}, x.value, x.field).Err()
}

func (h *Hub) startRoutes() {
	c := h.replicas
	if c == nil {
		return
	}
	events := c.cfg.DB.Subscribe(h.ctx, c.kicks()+c.cfg.InstanceID)
	start, stop := context.WithTimeout(h.ctx, routeTimeout)
	_, _ = events.Receive(start)
	stop()
	h.wg.Go(func() {
		defer events.Close()
		ch := events.Channel(redis.WithChannelSize(512))
		for {
			select {
			case <-h.ctx.Done():
				return
			case x := <-c.cleanup:
				c.delete(h.ctx, x)
			case msg, ok := <-ch:
				if !ok {
					ch = nil
					continue
				}
				h.mu.Lock()
				if old := h.routes[msg.Payload]; old != nil {
					h.remove(old)
					if old.socket != nil {
						h.wg.Go(func() { _ = old.socket.Close(websocket.StatusNormalClosure, "Replaced by new connection") })
					}
				}
				h.mu.Unlock()
			}
		}
	})
}
