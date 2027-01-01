package devicetool

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// targetedKeys is in the answer of a Windows device that got keys for one
	// window. It refuses them before it sends any.
	targetedKeys     = "Windows targeted keyboard input"
	targetedKeysHint = `Nothing was typed. On Windows, keyboard commands only reach the window in front, so they take no --target. Bring the app to the front with ["invoke", "application.activate", "--target", "<app>"], capture the screen to confirm that the right window and input field have the focus, then run the same command without --target and --input-policy. Do not skip the check: the input goes to whatever is in front.`
)

var (
	unknownCommand = js.MustRegexp(`unknown invoke command ([\w.]+)`, false)
	// commandRow is a command in the help of Computer Use, with where it works.
	commandRow = js.MustRegexp(`(?:^|[\n\r\u2028\u2029]) {2}([a-z]\w*\.\w+)(?=\s)`, true)
	// Computer Use has these to look into itself.
	internalCommands = []string{"overlay.", "scan."}
)

// withCommands adds the way out to two failures that do not give it. A command
// that does not exist gets those that do, which only the device knows: releases
// rename them. Keys for one window on Windows get the steps that work. It
// follows `withAuvCommandHint`.
func (c *call) withCommands(ctx context.Context, result *js.Object, owner Enrollment) *js.Object {
	if js.Truthy(result.Get("success")) {
		return result
	}
	said := []string{}
	for _, text := range []any{result.Get("content"), js.AsObject(result.Get("error")).Get("message")} {
		if text, ok := text.(string); ok {
			said = append(said, text)
		}
	}
	failure := strings.Join(said, "\n")
	if strings.Contains(failure, targetedKeys) {
		return withHint(result, targetedKeysHint)
	}
	guess := unknownCommand.Find(failure)
	if guess == nil {
		return result
	}
	help := c.computerHelp(ctx, owner)
	if !js.Truthy(help.Get("success")) {
		return result
	}
	text := js.AsString(help.Get("content"))
	if value, err := js.Parse(text); err == nil && !js.Nullish(value) {
		text = js.AsString(js.AsObject(value).Get("output"))
	}
	var near, far []string
	group, _, _ := strings.Cut(guess.Groups[1], ".")
	for _, row := range commandRow.All(text) {
		name := row.Groups[1]
		switch {
		case slices.ContainsFunc(internalCommands, func(own string) bool { return strings.HasPrefix(name, own) }):
		case strings.HasPrefix(name, group+"."):
			near = append(near, name)
		default:
			far = append(far, name)
		}
	}
	if len(near)+len(far) == 0 {
		return result
	}
	return withHint(result, guess.Groups[1]+" does not exist, so nothing was done. The commands on this device are: "+strings.Join(append(near, far...), ", ")+
		`. Pick one of them and check its options with ["invoke", "<command>", "--help"].`)
}

func withHint(result *js.Object, hint string) *js.Object {
	if content := js.AsString(result.Get("content")); content != "" {
		hint = content + "\n\n" + hint
	}
	return result.With("content", hint)
}

// computerHelp asks the device for its commands, or returns nil. Asking twice
// does no harm, so this call needs no route.
func (c *call) computerHelp(ctx context.Context, owner Enrollment) *js.Object {
	ctx, cancel := context.WithDeadline(ctx, c.until)
	defer cancel()
	request := c.name(owner)
	request.DispatchID += "/help"
	request.ToolCallID, request.ActionID = request.DispatchID, request.DispatchID
	request.Identifier, request.ToolName, request.Arguments = store.FormerComputerUse, "runCommand", js.Stringify(js.Obj("argv", []any{"invoke", "--help"}))
	request.DeadlineMS, request.TimeoutMS = c.until.UnixMilli(), int64(c.allowed)
	ask := func() (devicegateway.Result, error) {
		info, err := c.Gateway.Lookup(ctx, request.Target, c.programs()...)
		if err != nil || !info.Online {
			return devicegateway.Result{Status: "offline"}, err
		}
		request.Authority, request.RouteVersion, request.SessionEpoch = info.Authority, info.RouteVersion, info.SessionEpoch
		return c.Gateway.Dispatch(ctx, request)
	}
	for wait, next := leastWait, ask; ; wait = min(wait*3/2, mostWait) {
		result, err := next()
		if result.Status == "completed" {
			body, _ := js.Parse(string(result.Result))
			if js.AsObject(body) == nil {
				return nil
			}
			return normalized(js.AsObject(body))
		}
		if err != nil || result.Status != "pending" {
			return nil
		}
		next = func() (devicegateway.Result, error) { return c.Gateway.Probe(ctx, request) }
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		}
	}
}
