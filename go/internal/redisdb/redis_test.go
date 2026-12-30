package redisdb

import (
	"testing"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
)

// A worker without turns still sends short bursts of commands. A new connection
// costs a TLS handshake and a login each time.
func TestBurstsReuseConnections(t *testing.T) {
	db, err := Open(testredis.URL(t), "pool", 12)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const burst = 12
	for range 5 {
		conns := make([]*redis.Conn, burst)
		for i := range conns {
			conns[i] = db.Conn()
			if err := conns[i].Ping(t.Context()).Err(); err != nil {
				t.Fatal(err)
			}
		}
		for _, conn := range conns {
			conn.Close()
		}
	}
	if opened := db.PoolStats().Misses; opened > burst {
		t.Fatalf("%d connections opened for bursts of %d", opened, burst)
	}
}
