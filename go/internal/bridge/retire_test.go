package bridge

import (
	"context"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestPublisherRetirementIsScopedToOriginalOpen(t *testing.T) {
	pool, dials := testPool(t, func(c *websocket.Conn) {
		var open string
		for {
			var request frame
			if wsjson.Read(t.Context(), c, &request) != nil {
				return
			}
			var signals []reply
			switch request.Type {
			case "open":
				open = request.ID
			case "probe":
				signals = []reply{
					{Type: "reject", ID: "another", Seq: 1, Code: "stale_publisher"},
					{Type: "reject", ID: open, Seq: 2, Code: "stale_publisher"},
					{Type: "reject", ID: open, Seq: 1, Code: "rejected"},
				}
			case "observe":
				signals = []reply{{Type: "reject", ID: open, Seq: 1, Code: "stale_publisher"}}
			}
			for _, r := range signals {
				if wsjson.Write(t.Context(), c, r) != nil {
					return
				}
			}
			if wsjson.Write(t.Context(), c, reply{Type: "ack", ID: request.ID, Seq: request.Seq}) != nil {
				return
			}
		}
	})
	ctx, stop := context.WithTimeout(t.Context(), 3*time.Second)
	defer stop()
	publisher, observer := acquire(t, pool), acquire(t, pool)
	writer, retire := context.WithCancel(ctx)
	defer retire()
	publisher.WatchPublisher(retire)
	if err := publisher.Call(writer, "open", nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := observer.Call(ctx, "probe", nil, nil); err != nil || writer.Err() != nil {
		t.Fatal("unrelated reply cancelled writer", err)
	}
	if err := observer.Call(ctx, "observe", nil, nil); err != nil || writer.Err() != context.Canceled {
		t.Fatal("missing retirement", err)
	}
	publisher.Close()
	if err := observer.Call(ctx, "observe", nil, nil); err != nil || dials.Load() != 1 {
		t.Fatal("retirement disrupted a sibling stream", err, dials.Load())
	}
	// A normal close must forget watchers even if the peer never sends a
	// retirement notice (older deployments and completed operations).
	quiet := acquire(t, pool)
	valid, done := context.WithCancel(ctx)
	defer done()
	quiet.WatchPublisher(done)
	if err := quiet.Call(ctx, "open", nil, nil); err != nil {
		t.Fatal(err)
	}
	quiet.Close()
	if err := observer.Call(ctx, "observe", nil, nil); err != nil || valid.Err() != nil {
		t.Fatal("obsolete watcher retained", err)
	}
}
