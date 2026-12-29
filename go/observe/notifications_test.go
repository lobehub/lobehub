package observe

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/keys"
)

func TestNotificationsThatRedisDidNotTake(t *testing.T) {
	r := NewRegistry(Info{})
	hook := Notifications(r.Registerer(), NotifyTurn, NotifyView)
	ctx, refused := t.Context(), errors.New("NOPERM")
	send := func(err error, args ...any) {
		_ = hook.ProcessHook(func(context.Context, redis.Cmder) error { return err })(ctx, redis.NewIntCmd(ctx, args...))
	}
	send(nil, "publish", keys.Signal+"d", "op")
	send(refused, "publish", keys.Signal+"d", "op")
	send(refused, "get", keys.Signal+"d")
	send(refused, "spublish", keys.Gateway+"d:head", "op")
	send(refused, "publish", keys.Gateway+"d:replace:one", "op")
	send(refused, "publish", "somewhere", "op")
	// In a pipeline each command has its own answer.
	good, bad := redis.NewIntCmd(ctx, "publish", keys.Peer+"d:one", "op"), redis.NewIntCmd(ctx, "publish", keys.Peer+"d:two", "op")
	bad.SetErr(refused)
	_ = hook.ProcessPipelineHook(func(context.Context, []redis.Cmder) error { return refused })(ctx, []redis.Cmder{good, bad})

	w := httptest.NewRecorder()
	r.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	for _, kind := range []string{"turn", "view", "run", "device", "other"} {
		if want := `agent_runtime_notifications_failed_total{engine="go-v1",kind="` + kind + `"} 1` + "\n"; !strings.Contains(w.Body.String(), want) {
			t.Error("missing", want)
		}
	}
}
