package devicetool

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/loop/store"
)

var (
	unknownCommand = js.MustRegexp(`unknown invoke command ([\w.]+)`, false)
	// commandRow is a command in the help of Computer Use, with where it works.
	commandRow = js.MustRegexp(`(?:^|[\n\r\u2028\u2029]) {2}([a-z]\w*\.\w+)(?=\s)`, true)
	// Computer Use has these to look into itself.
	internalCommands = []string{"overlay.", "scan."}
	captureCommand   = js.MustRegexp(`^(?:display|screen|window)\.capture(?:Region)?$`, false)
)

// readTime is how long the device gets to hand over a picture it took.
const readTime = 30 * time.Second

// withCaptures attaches the pictures that a command took, so that the model
// sees them without a call to open each file. It follows `withCapturedImages`.
func (c *call) withCaptures(ctx context.Context, result *js.Object, owner Enrollment) *js.Object {
	state := js.AsObject(result.Get("state"))
	argv, _ := js.AsArray(state.Get("argv"))
	if !js.Truthy(result.Get("success")) || len(argv) < 2 {
		return result
	}
	if command, ok := argv[1].(string); !ok || !captureCommand.Test(command) {
		return result
	}
	var paths []string
	artifacts, _ := js.AsArray(js.AsObject(state.Get("output")).Get("artifacts"))
	for _, artifact := range artifacts {
		path, ok := js.AsObject(artifact).Get("file_path").(string)
		if kind := js.AsString(js.AsObject(artifact).Get("content_type")); ok && strings.HasPrefix(kind, "image/") {
			paths = append(paths, path)
		}
	}
	if len(paths) == 0 {
		return result
	}
	reads := make([]*js.Object, len(paths))
	var all sync.WaitGroup
	for i, path := range paths {
		all.Go(func() { reads[i] = c.readCapture(ctx, i, path, owner) })
	}
	all.Wait()
	images, why := []any{}, ""
	for _, read := range reads {
		shown, _ := js.AsArray(js.AsObject(read.Get("state")).Get("images"))
		if len(shown) > 0 && js.AsString(js.AsObject(shown[0]).Get("url")) != "" {
			images = append(images, shown[0])
		} else if why == "" {
			why = js.AsString(read.Get("content"))
		}
	}
	content := js.AsString(result.Get("content")) + "\n\n"
	switch {
	case len(images) > 0:
		return result.With("content", content+"The captured image is attached to this result. Look at it directly; do not open its file_path with readFile.", "state", state.With("images", images))
	case why != "":
		return result.With("content", content+"The captured image is not attached: "+why)
	}
	return result.With("content", content+"The captured image is not attached.")
}

// readCapture has the device upload a picture as it does for `readFile`. The
// command is over, so this has a time of its own.
func (c *call) readCapture(ctx context.Context, i int, path string, owner Enrollment) *js.Object {
	args := js.Obj("path", path)
	read := c.aside(ctx, owner, "/capture/"+strconv.Itoa(i), time.Now().Add(readTime), readTime.Milliseconds(), deviceCall{localSystem, "readFile", args})
	if read == nil {
		return nil
	}
	return c.uploadRead(ctx, read, args, owner)
}

// withCommands answers a command that does not exist with those that do. Only
// the device knows them: releases rename them. It follows `withAuvCommandHint`.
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
	guess := unknownCommand.Find(strings.Join(said, "\n"))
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
	hint := guess.Groups[1] + " does not exist, so nothing was done. The commands on this device are: " + strings.Join(append(near, far...), ", ") +
		`. Pick one of them and check its options with ["invoke", "<command>", "--help"].`
	if content := js.AsString(result.Get("content")); content != "" {
		hint = content + "\n\n" + hint
	}
	return result.With("content", hint)
}

// computerHelp asks the device for its commands, or returns nil.
func (c *call) computerHelp(ctx context.Context, owner Enrollment) *js.Object {
	return c.aside(ctx, owner, "/help", c.until, int64(c.allowed), deviceCall{store.FormerComputerUse, "runCommand", js.Obj("argv", []any{"invoke", "--help"})})
}

// aside asks the device something that belongs to the call, or returns nil.
// Asking twice does no harm, so this needs no route.
func (c *call) aside(ctx context.Context, owner Enrollment, name string, until time.Time, allowed int64, what deviceCall) *js.Object {
	ctx, cancel := context.WithDeadline(ctx, until)
	defer cancel()
	request := c.name(owner)
	request.DispatchID += name
	request.ToolCallID, request.ActionID = request.DispatchID, request.DispatchID
	request.Identifier, request.ToolName, request.Arguments = what.identifier, what.api, js.Stringify(what.arguments)
	request.DeadlineMS, request.TimeoutMS = until.UnixMilli(), allowed
	ask := func() (device.Result, error) {
		info, err := c.Gateway.Lookup(ctx, request.Target, c.programs()...)
		if err != nil || !info.Online {
			return device.Result{Status: "offline"}, err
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
		next = func() (device.Result, error) { return c.Gateway.Probe(ctx, request) }
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		}
	}
}
