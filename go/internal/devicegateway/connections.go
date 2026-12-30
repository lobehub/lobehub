package devicegateway

import (
	"slices"
	"strings"
)

// link says which program of a device opened a connection. Several can be
// connected at once, such as `lh connect` next to the desktop app.
type link struct {
	// ID is of the installation. Only a connection with the same one is replaced.
	ID string
	// Channel is what the program calls itself. It decides who gets a call.
	Channel string
}

// of names the connection of a program that does not name it after its device,
// so that its newest one wins.
func (l link) of(t Target) link {
	if l.ID == "" || len(l.ID) > 256 {
		l.ID = t.DeviceID
	}
	return l
}

// channels are in order of preference. The desktop app can restart during a
// turn, for example to update itself.
var channels = []string{"cli", "cli-dev", "desktop", "desktop-dev"}

// serves tells whether a program of one of the kinds opened the channel. LobeHub
// Server and the Worker know the same kinds: `cli` and `desktop`.
func serves(channel string, kinds []string) bool {
	return len(kinds) == 0 || slices.Contains(channels, channel) && slices.Contains(kinds, strings.TrimSuffix(channel, "-dev"))
}

func rank(channel string) int {
	if i := slices.Index(channels, channel); i >= 0 {
		return i
	}
	return len(channels)
}

// connections are the sessions of each device by the ID of their link. Epochs
// never repeat within a device, so one also tells which connection is meant.
type connections map[Target]map[string]*session

func (c connections) add(s *session) {
	if s.ownerKey == "" && s.Target.UserID != "" {
		s.ownerKey = "user:" + s.Target.UserID
	}
	if c[s.Target] == nil {
		c[s.Target] = map[string]*session{}
	}
	c[s.Target][s.link.ID] = s
}

func (c connections) remove(s *session) {
	delete(c[s.Target], s.link.ID)
	if len(c[s.Target]) == 0 {
		delete(c, s.Target)
	}
}

func (c connections) has(s *session) bool { return c[s.Target][s.link.ID] == s }

func (c connections) count() (n int) {
	for _, all := range c {
		n += len(all)
	}
	return n
}

// full tells whether t can have no further session. The ID of a link is not
// signed, so one ticket could otherwise take the places of everyone else.
// Counting by ownerKey ensures canonical targets (whose UserID is empty) stay
// isolated per owner instead of colliding in a single shared bucket.
func (c connections) full(t Target, ownerKey string) bool {
	if len(c[t]) >= maxLinksPerDevice {
		return true
	}
	if ownerKey == "" && t.UserID != "" {
		ownerKey = "user:" + t.UserID
	}
	own := 0
	for _, sessions := range c {
		for _, s := range sessions {
			if s.ownerKey == ownerKey {
				own++
			}
		}
	}
	return own >= maxUserSessions || c.count() >= maxSessions
}

// best is the connection that gets the next call of a device. Without kinds any
// program can run the call.
func (c connections) best(t Target, kinds ...string) (best *session) {
	for _, s := range c[t] {
		if !serves(s.link.Channel, kinds) {
			continue
		}
		if best == nil || rank(s.link.Channel) < rank(best.link.Channel) ||
			rank(s.link.Channel) == rank(best.link.Channel) && s.SessionEpoch > best.SessionEpoch {
			best = s
		}
	}
	return best
}

func (c connections) at(t Target, epoch uint64) *session {
	for _, s := range c[t] {
		if s.SessionEpoch == epoch {
			return s
		}
	}
	return nil
}
