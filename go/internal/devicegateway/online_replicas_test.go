package devicegateway

import (
	"reflect"
	"testing"
)

func TestPresenceOnAnyReplica(t *testing.T) {
	first, second := pair(t, nil)
	ws, _ := first.connectAs(t, owner, "", "{}")
	for _, f := range []*fixture{first, second} {
		if got := f.listed(t, ask("alice", "", "laptop", "phone")); !reflect.DeepEqual(got, []string{"laptop"}) {
			t.Fatal(got)
		}
		if got := f.listed(t, ask("bob", "", "laptop")); len(got) != 0 {
			t.Fatal(got)
		}
	}
	ws.CloseNow()
	within(t, func() bool { return len(second.listed(t, ask("alice", "", "laptop"))) == 0 })
	second.replicas.cfg.DB.Close()
	if status, raw := second.presence(t, second.server(), ask("alice", "", "laptop")); status != 503 {
		t.Fatal(status, raw)
	}
}
