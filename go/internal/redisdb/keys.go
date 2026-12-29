// Package redisdb opens the Redis that the Go services share, and lists every
// name that the agent engine uses there. The Go services and LobeHub Server may share an instance, so all of them start with
// "agent:" and the second part says what they are for. Each side keeps to its
// own second parts and never reads or writes those of the other.
//
// A script or a transaction can only use keys of one hash slot. What changes
// together belongs to one turn or to one device, whose ID is the hash tag:
//
//	agent:exec:v1:<deployment>:{<turn>}:head
//
// A list of the whole deployment is one key without a tag, and changes by
// itself, see the agenda package.
package redisdb

import (
	"net/url"
	"strings"
)

// Prefixes of the Go services. The deployment follows.
const (
	Catalog     = "agent:catalog:"         // tool catalogs that turns refer to
	Context     = "agent:context:"         // context snapshots of recent messages
	Device      = "agent:device:v1:"       // where devices are connected, and their calls
	DeviceRoute = "agent:device-route:v1:" // which way a call of a turn went
	Exec        = "agent:exec:v1:"         // turns that run, and what workers tell each other
	Gateway     = "agent:gateway:v1:"      // recent events of turns
	Trace       = "agent:trace:v1:"        // the record of a turn on its way to storage
)

// LobeHub has the second parts that LobeHub Server uses. A test there keeps the
// list equal to HOST_AREAS in apps/server/src/services/redis/agentRuntimeHost.ts.
var LobeHub = []string{"approval", "child", "steer", "tool", "turn"}

// Escape writes an ID so that it cannot be mistaken for a part of a name. A
// client chooses the ID of its device, which may hold braces and colons.
func Escape(id string) string { return url.QueryEscape(id) }

// Of names something that a deployment has once, or that is told apart by IDs.
func Of(prefix, deployment string, ids ...string) string {
	var name strings.Builder
	name.WriteString(prefix)
	name.WriteString(Escape(deployment))
	for _, id := range ids {
		name.WriteByte(':')
		name.WriteString(Escape(id))
	}
	return name.String()
}

// The channels of the notifications. Nothing depends on one that is lost.

// Signals is where workers hear that a turn has news.
func Signals(deployment string) string { return Of(Exec, deployment, "signal") }

// Views is where a worker hears questions about turns, and the answers to its own.
func Views(deployment, worker string) string { return Of(Exec, deployment, "view", worker) }

// Changes is where gateways hear that a run has new events.
func Changes(deployment string) string { return Of(Gateway, deployment, "changed") }

// Replaced is where a gateway hears that a device is connected elsewhere.
func Replaced(deployment, gateway string) string { return Of(Device, deployment, "replace", gateway) }

// In names something of an owner. All its keys are in the hash slot of the owner,
// which is a turn, or the user, workspace and device of a device.
func In(prefix, deployment string, owner []string, ids ...string) string {
	var name strings.Builder
	name.WriteString(prefix)
	name.WriteString(Escape(deployment))
	name.WriteString(":{")
	for i, id := range owner {
		if i > 0 {
			name.WriteByte(':')
		}
		name.WriteString(Escape(id))
	}
	name.WriteByte('}')
	for _, id := range ids {
		name.WriteByte(':')
		name.WriteString(Escape(id))
	}
	return name.String()
}
