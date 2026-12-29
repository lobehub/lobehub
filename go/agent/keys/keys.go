// Package keys lists every name that the agent engine uses in Redis. The Go
// services and LobeHub Server may share an instance, so all of them start with
// "agent:" and the second part says what they are for. Each side keeps to its
// own second parts and never reads or writes those of the other.
package keys

// Prefixes of the Go services. The deployment follows, as a digest.
const (
	Catalog = "agent:catalog:"    // tool catalogs that turns refer to
	Context = "agent:context:"    // context snapshots of recent messages
	Exec    = "agent:exec:v1:"    // turns that run, and the devices they use
	Gateway = "agent:gateway:v1:" // recent events, and where devices are connected
	Peer    = "agent:peer:"       // questions between workers
	Signal  = "agent:signal:"     // tells workers that a turn has news
)

// LobeHub has the second parts that LobeHub Server uses. A test there keeps the
// list equal to HOST_AREAS in apps/server/src/services/redis/loopHost.ts.
var LobeHub = []string{"approval", "child", "steer", "tool", "turn"}
