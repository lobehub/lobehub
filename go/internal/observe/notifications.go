package observe

import (
	"context"
	"strings"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/redisdb"
)

// Whom a notification in Redis is for.
const (
	// NotifyTurn tells workers that a turn has news.
	NotifyTurn = "turn"
	// NotifyView is a question to another worker about a turn, or its answer.
	NotifyView = "view"
	// NotifyRun tells gateways that a run has new events.
	NotifyRun = "run"
	// NotifyDevice tells a gateway that a device is connected elsewhere.
	NotifyDevice = "device"

	notifyOther = "other"
)

func notifies(channel string) string {
	is := func(prefix, what string) bool {
		rest, ok := strings.CutPrefix(channel, prefix)
		_, name, _ := strings.Cut(rest, ":") // The deployment comes first.
		kind, _, _ := strings.Cut(name, ":")
		return ok && kind == what
	}
	switch {
	case is(redisdb.Exec, "signal"):
		return NotifyTurn
	case is(redisdb.Exec, "view"):
		return NotifyView
	case is(redisdb.Device, "replace"):
		return NotifyDevice
	case is(redisdb.Gateway, "changed"):
		return NotifyRun
	}
	return notifyOther
}

// Notifications returns a hook that counts the PUBLISH commands of a client
// that failed. Whoever sends one goes on: the news is found later without it.
// This number is then the only sign that everything takes longer. Kinds are
// those that this process sends, which begin at zero.
//
// It does not see a PUBLISH inside a script.
func Notifications(to prometheus.Registerer, kinds ...string) redis.Hook {
	failed := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "agent_runtime_notifications_failed_total",
		Help: "Notifications that Redis did not take, by whom they are for. The work goes on, but it is noticed later.",
	}, []string{"kind"})
	to.MustRegister(failed)
	for _, kind := range append(kinds, notifyOther) {
		failed.WithLabelValues(kind)
	}
	return notifications{failed}
}

type notifications struct{ failed *prometheus.CounterVec }

func (notifications) DialHook(next redis.DialHook) redis.DialHook { return next }

func (n notifications) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		err := next(ctx, cmd)
		n.look(cmd, err)
		return err
	}
}

func (n notifications) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		err := next(ctx, cmds)
		for _, cmd := range cmds {
			n.look(cmd, cmd.Err())
		}
		return err
	}
}

func (n notifications) look(cmd redis.Cmder, err error) {
	if err == nil || cmd.Name() != "publish" && cmd.Name() != "spublish" {
		return
	}
	channel := ""
	if args := cmd.Args(); len(args) > 1 {
		channel, _ = args[1].(string)
	}
	n.failed.WithLabelValues(notifies(channel)).Inc()
}
