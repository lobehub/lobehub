// Package devicetool runs the calls of device tools. It gives a device the same
// calls, and the model the same results, as the TypeScript engine did.
package devicetool

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// leastTime is the shortest time a device gets, in milliseconds.
	leastTime = 5000
	// connectTime is how long a gateway may be out of reach.
	connectTime = 5 * time.Second
	// lastTime is how long the result of a call is looked for after its deadline.
	lastTime = 5 * time.Second
	// stopTime is how long it may take to tell a device to stop.
	stopTime = 5 * time.Second
	// hostTime bounds a call to LobeHub that belongs to a finished one.
	hostTime = 30 * time.Second

	leastWait, mostWait = 250 * time.Millisecond, 2 * time.Second
	// holdTime is how long the gateway may wait for a device before it answers a
	// question. It has to fit into the time for a reply there, also after a new
	// connection to the Worker of the device.
	holdTime = 25 * time.Second
	// watchTime is the same for a call that may run again: whether its device
	// left is only seen between two questions.
	watchTime = 5 * time.Second
	// mostAgain is how often a device that came back gets such a call again. The
	// previous gateway did it as often.
	mostAgain = 3
	// mostCheck is the longest time between two looks at a parked command.
	mostCheck = 30 * time.Second

	defaultLimit = 25000
	// mostArguments is what the previous gateway took in one message.
	mostArguments = 32 << 20
)

// Enrollment is who a device is enrolled for. WorkspaceID is empty for a
// personal device.
type Enrollment = store.Enrollment

// Access knows what a run may use now. A store.Store is one.
type Access interface {
	Device(ctx context.Context, scope *agentruntimev1.TurnScope, id string) (store.Device, bool, error)
	Changed(ctx context.Context, scope *agentruntimev1.TurnScope, identifier, device string, began *js.Object) (bool, error)
	Disabled(ctx context.Context, scope *agentruntimev1.TurnScope, identifier, api string) (bool, error)
}

// Gateway reaches connected devices. A device.Client is one.
type Gateway interface {
	Lookup(ctx context.Context, target devicegateway.Target, kinds ...string) (devicegateway.Info, error)
	Dispatch(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error)
	Probe(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error)
	Cancel(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error)
}

// Host is LobeHub Server. It runs what needs its files and credentials, and
// also what is rare: it reaches the devices that Go does not, wakes managed
// ones and runs hooks.
type Host interface {
	ExecuteTool(ctx context.Context, request *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error
}

type Config struct {
	Gateway Gateway
	// Absent reports that no device can connect to the gateway: the host then
	// makes all calls. Any gateway serves devices when it is nil.
	Absent func(ctx context.Context) bool
	Access Access
	Host   Host
	Routes Routes
	// MCPKey signs the calls of MCP servers on a device. The host runs them
	// when it is empty. Leave it empty until Changed and Disabled know the
	// names of such servers, and until the model gets structured results as
	// `toMcpModelContent` gives them.
	MCPKey []byte
}

type Runner struct {
	Config
	tokens tokens
}

var _ engine.Tools = (*Runner)(nil)

func New(config Config) *Runner { return &Runner{Config: config} }

// call is one attempt to run a tool.
type call struct {
	*Runner
	facts
	request *agentruntimev1.ExecuteToolRequest
	began   time.Time
	// took is how long the device says it worked, in milliseconds, or anything
	// else when it does not say.
	took any
	// until ends the attempt, and allowed is the time it had from the start.
	until   time.Time
	allowed float64
	// way is the saved route of the call. It is inherited when another attempt
	// may have sent the call.
	way       string
	inherited bool
	// checked is set once this attempt found that the run may make the call.
	checked bool
	// again counts how often a device that came back got the call once more, and
	// epoch is the connection that had it last, if known.
	again int
	epoch uint64
	// me names this attempt.
	me string
	// accept tells the engine that the call is on its way.
	accept func() error
}

func thrown(name, message string) agentruntime.Exception {
	return agentruntime.Exception{Fields: js.Obj("name", name, "message", message)}
}

func (r *Runner) read(request *agentruntimev1.ExecuteToolRequest) (*call, error) {
	parse := func(name, text string) (*js.Object, error) {
		if text == "" {
			return nil, nil
		}
		value, err := js.Parse(text)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		return js.AsObject(value), nil
	}
	runtime, err := parse("runtime", request.GetRuntimeJson())
	if err != nil {
		return nil, err
	}
	manifest, err := parse("manifest", request.GetManifestJson())
	if err != nil {
		return nil, err
	}
	c := &call{Runner: r, request: request, began: time.Now(), me: rand.Text(), facts: facts{
		turn: request.GetTurnId(), dispatch: request.GetDispatchId(), identifier: request.GetIdentifier(), api: request.GetApiName(),
		scope: request.GetScope(), device: js.AsObject(runtime.Get("device")), step: js.AsObject(runtime.Get("step")), manifest: manifest,
	}}
	c.id, c.directory = js.AsString(c.device.Get("id")), js.AsString(c.device.Get("workingDirectory"))
	if c.args, _ = js.Parse(request.GetArgumentsJson()); !js.Truthy(c.args) || js.IsUndefined(c.args) {
		c.args = js.Obj()
	}
	c.allowed, _ = c.device.Get("timeoutMs").(float64)
	c.until = time.UnixMilli(request.GetDeadlineMs())
	if c.allowed > 0 {
		c.until = c.until.Add(time.Duration(max(0, leastTime-c.allowed)) * time.Millisecond)
	}
	return c, nil
}

// ours reports whether the call may be one for Go. The others need files or
// credentials that only the host has, or its hooks.
func (c *call) ours() bool {
	switch {
	case c.device.Get("hosted") == true:
		return false
	case !c.mcp() && (c.manifest.Get("type") != "builtin" || c.request.GetSource() == "mcp"):
		// A connector can have the name of a built-in tool. Its server gets the
		// call, whose approval followed the rules of the connector. That holds
		// when the connector is gone by the time of the approval as well.
		return false
	case !c.device.Has("sandbox") || !c.device.Has("binding"):
		// The host did not say what it asks of the device. Do not guess: the
		// owner may want a sandbox.
		return false
	case c.runs():
		return !js.AsObject(c.args).Has("credentialKey")
	case c.identifier == browser && c.id == "":
		// A run without a device has the browser of its sandbox.
		return false
	case !c.mcp():
		return slices.Contains(builtins[c.identifier], c.api)
	}
	return len(c.MCPKey) > 0 && c.id != "" && c.request.GetSource() != "builtin"
}

// errAway sends a call to the host because Go does not reach the device. No
// device got it.
var errAway = errors.New("the device is not connected here")

// errUnsent means that the attempt before this one did not get the call out, so
// that it starts from the beginning.
var errUnsent = errors.New("no device got the call yet")

func (r *Runner) ExecuteTool(ctx context.Context, request *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
	c, err := r.read(request)
	if err != nil {
		return connect.NewError(connect.CodeInvalidArgument, err)
	}
	if len(request.GetContinuation()) > 0 {
		// Whoever let the call wait looks after it.
		if p := readParked(request.GetContinuation()); p != nil {
			return c.goOn(ctx, p, receive)
		}
		return c.toHost(ctx, receive)
	}
	if !c.ours() {
		return c.toHost(ctx, receive)
	}
	event, err := c.execute(ctx, receive)
	if errors.Is(err, errAway) {
		if err := c.take(ctx, route{Host: true}); err != nil {
			return err
		}
		return c.toHost(ctx, receive)
	}
	if err != nil {
		return err
	}
	return receive(event)
}

func (c *call) absent(ctx context.Context) bool { return c.Absent != nil && c.Absent(ctx) }

// toHost has LobeHub Server run the whole call.
func (c *call) toHost(ctx context.Context, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
	request := c.request
	if !c.mcp() {
		request = proto.CloneOf(request)
		request.DeadlineMs += engine.HostTime(time.Duration(c.allowed) * time.Millisecond).Milliseconds()
	}
	return c.Host.ExecuteTool(ctx, request, receive)
}

// execute answers the call from here, or fails with errAway.
func (c *call) execute(ctx context.Context, receive func(*agentruntimev1.ExecuteToolEvent) error) (*agentruntimev1.ExecuteToolEvent, error) {
	c.accept = sync.OnceValue(func() error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Accepted{Accepted: &agentruntimev1.Accepted{}}})
	})
	way, err := c.look(ctx)
	switch {
	case err != nil:
		return nil, err
	case way.Host || c.way == "" && c.absent(ctx):
		return nil, errAway
	case c.way != "" && c.absent(ctx):
		// Unavailable would say that the call did not start.
		return nil, connect.NewError(connect.CodeUnknown, errors.New("the gateway does not reach the device that got the call"))
	case c.way != "":
		// What the device did counts, whoever may use it now.
		c.inherited, c.again, c.epoch = true, way.Again, way.Epoch
		if err := c.accept(); err != nil {
			return nil, err
		}
	}
	owner := way.Owner
	var answer *js.Object
	for sent := c.inherited; ; sent = false {
		if !sent {
			var result *js.Object
			if owner, result, err = c.permitted(ctx); err != nil {
				return nil, err
			}
			if js.Truthy(result.Get("success")) {
				return c.event(result, js.Obj()), nil
			}
			if result != nil {
				return c.settled(ctx, result), nil
			}
			c.checked = true
		}
		if answer, err = c.ask(ctx, owner, sent); !errors.Is(err, errUnsent) {
			break
		}
	}
	if err != nil {
		return nil, err
	}
	result := c.finished(ctx, answer, owner)
	if shell := watchedShell(js.AsObject(result.Get("state"))); shell != "" && c.runs() && c.scope.GetAgentId() != "" && c.scope.GetTopicId() != "" {
		return c.park(shell, js.AsObject(result.Get("state")), owner), nil
	}
	return c.settled(ctx, result), nil
}

// permitted finds the owner of the device, or says why there is no call.
func (c *call) permitted(ctx context.Context) (owner Enrollment, instead *js.Object, err error) {
	if !c.mcp() && c.scope.GetAgentId() != "" {
		changed, err := c.Access.Changed(ctx, c.scope, c.identifier, c.id, js.AsObject(c.device.Get("binding")))
		if err != nil {
			return owner, nil, unavailable("look up the agent", err)
		}
		if changed {
			// The host knows what exactly it refuses.
			return owner, nil, errAway
		}
	}
	// Like in LobeHub, a failed lookup does not hold up the call.
	if off, err := c.Access.Disabled(ctx, c.scope, c.identifier, c.api); err == nil && off {
		return owner, turnedOff(c.api), nil
	}
	if result := c.answer(c.request.GetArgumentsJson()); result != nil {
		return owner, result, nil
	}
	device, ok, err := c.Access.Device(ctx, c.scope, c.id)
	if err != nil {
		return owner, nil, unavailable("look up the device", err)
	}
	workspace := c.scope.GetWorkspaceId()
	if c.device.Get("scope") == "personal" {
		workspace = ""
	}
	var result *js.Object
	switch open := c.opens(device, ok); {
	case ok && open:
		return device.Owner, nil, nil
	case open || !ok && workspace != "":
		result = gone(c.id, workspace)
	case c.mcp():
		result = mcpNotShared(c.identifier)
	default:
		result = notOpen()
	}
	if !c.mcp() {
		result = withoutReplay(result)
	}
	return owner, result, nil
}

// name identifies the call at the gateway. The tool call ID of the model is no
// part of it, since a provider may use one twice.
func (c *call) name(owner Enrollment) devicegateway.Request {
	id := c.dispatch
	if c.again > 0 {
		id += fmt.Sprintf("/%d", c.again)
	}
	return devicegateway.Request{
		Target:      devicegateway.Target{UserID: owner.UserID, WorkspaceID: owner.WorkspaceID, DeviceID: c.id},
		OperationID: c.turn, ToolCallID: id, ActionID: id, DispatchID: id,
	}
}

func refusedAs(err error, reasons ...string) bool {
	var refused *devicegateway.Refusal
	return errors.As(err, &refused) && slices.Contains(reasons, refused.Reason)
}

// ask has the device run the call and returns its answer, or a result that says
// why there is none. Once the device may have it, the gateway is only asked what
// became of it. Only a call that just reads goes out again, when the device comes
// back without the answer.
func (c *call) ask(ctx context.Context, owner Enrollment, sent bool) (*js.Object, error) {
	patience := time.Now().Add(connectTime)
	for wait := leastWait; ; {
		name := c.name(owner)
		switch late := !time.Now().Before(c.until); {
		case ctx.Err() != nil:
			return nil, c.stopped(ctx, name, sent || c.inherited)
		case late && (sent || c.inherited):
			if answer := c.lastLook(ctx, name); answer != nil {
				return answer, nil
			}
			if ctx.Err() != nil {
				return nil, c.stopped(ctx, name, true)
			}
			return timedOut(c.allowed), nil
		case late || !sent && !c.inherited && time.Now().After(patience):
			return nil, errAway
		}
		limited, cancel := context.WithDeadline(ctx, c.until)
		asked := time.Now()
		result, err := c.once(limited, owner, &sent)
		cancel()
		var failed *connect.Error
		if result != nil || errors.Is(err, errAway) || errors.Is(err, errUnsent) || errors.As(err, &failed) {
			return result, err
		}
		if held := time.Since(asked); held >= holdTime || sent && c.repeats() && held >= watchTime {
			// The gateway waited for the device. The next question can follow at
			// once, so that no result comes in between.
			wait = leastWait
			continue
		}
		// It cannot wait, or something broke.
		select {
		case <-ctx.Done():
		case <-time.After(min(wait, time.Until(c.until))):
		}
		wait = min(wait*3/2, mostWait)
	}
}

// lastLook reads what the device did by the end of its time. It can have
// finished since the last question, or before this worker took over.
func (c *call) lastLook(ctx context.Context, name devicegateway.Request) *js.Object {
	ctx, cancel := context.WithTimeout(ctx, lastTime)
	defer cancel()
	for {
		result, err := c.Gateway.Probe(ctx, name)
		var refused *devicegateway.Refusal
		if err == nil || errors.As(err, &refused) {
			return c.answered(result)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(leastWait):
		}
	}
}

// once takes the next step towards an answer. Without one it returns nil. An
// error is one of the gateway, unless it ends the call here.
func (c *call) once(ctx context.Context, owner Enrollment, sent *bool) (*js.Object, error) {
	name := c.name(owner)
	if *sent {
		left, back, err := c.left(ctx, name)
		if err != nil {
			return nil, err
		}
		question := name
		switch {
		case left:
			// It may have answered before, or on its new connection. If not, it has
			// some more time to come back.
			c.until = time.UnixMilli(c.request.GetDeadlineMs()).Add(engine.ReconnectTime)
		case c.repeats():
			question.WaitMS = min(watchTime, time.Until(c.until)).Milliseconds()
		default:
			question.WaitMS = min(holdTime, time.Until(c.until)).Milliseconds()
		}
		result, err := c.Gateway.Probe(ctx, question)
		if !refusedAs(err, devicegateway.NeverSent) {
			if answer := c.answered(result); answer != nil || err != nil || !back || c.again >= mostAgain {
				return answer, err
			}
			c.again++
			name = c.name(owner)
		}
		*sent = false
		// From now on nobody else sends it.
		if err := c.take(ctx, c.mine(name)); err != nil {
			return nil, err
		}
		if !c.checked {
			return nil, errUnsent
		}
	}
	info, err := c.Gateway.Lookup(ctx, name.Target, c.programs()...)
	if err != nil {
		return nil, err
	}
	if !info.Online {
		return nil, c.away(ctx, name, sent)
	}
	what := c.deviceCall(ctx)
	request := name
	request.Authority, request.RouteVersion, request.SessionEpoch = info.Authority, info.RouteVersion, info.SessionEpoch
	request.Identifier, request.ToolName, request.Arguments = what.identifier, what.api, js.Stringify(what.arguments)
	request.DeadlineMS, request.TimeoutMS = c.until.UnixMilli(), int64(c.allowed)
	if wire, err := bridge.Encode(request.Arguments); err != nil || len(wire) > mostArguments {
		return gatewayFailure(413, ""), nil
	}
	if err := c.accept(); err != nil {
		return nil, connect.NewError(connect.CodeCanceled, err)
	}
	c.epoch = info.SessionEpoch
	// Whoever took over since may have sent it.
	if err := c.take(ctx, c.mine(name)); err != nil {
		return nil, err
	}
	*sent = true
	result, err := c.Gateway.Dispatch(ctx, request)
	switch {
	case refusedAs(err, devicegateway.StaleSession, devicegateway.StaleRoute):
		*sent = false
		return nil, nil
	case refusedAs(err, devicegateway.TooLarge):
		return gatewayFailure(413, ""), nil
	case refusedAs(err, devicegateway.Invalid, "invalid_dispatch", "invalid_target"):
		return gatewayFailure(400, err.Error()), nil
	case err == nil && result.Status == "offline":
		*sent = false
		return nil, c.away(ctx, name, sent)
	}
	return c.answered(result), err
}

// mine is the route that lets this attempt send the call.
func (c *call) mine(name devicegateway.Request) route {
	return route{Owner: Enrollment{UserID: name.UserID, WorkspaceID: name.WorkspaceID}, By: c.me, Again: c.again, Epoch: c.epoch}
}

// repeats reports whether the device may get the call a second time.
func (c *call) repeats() bool { return c.device.Get("repeatable") == true && !c.mcp() }

// left reports whether the connection that has a call is gone, for one that may
// run again, and whether the device is back on another one.
func (c *call) left(ctx context.Context, name devicegateway.Request) (left, back bool, err error) {
	if !c.repeats() || c.epoch == 0 {
		return false, false, nil
	}
	info, err := c.Gateway.Lookup(ctx, name.Target, c.programs()...)
	left = !info.Online || info.SessionEpoch != c.epoch
	return left, left && info.Online, err
}

// away gives up a call whose device is not connected here. An attempt before
// this one can have sent it right before the device left. That is certain only
// now, as it can not use the lost connection anymore.
func (c *call) away(ctx context.Context, name devicegateway.Request, sent *bool) error {
	if c.inherited {
		if _, err := c.Gateway.Probe(ctx, name); !refusedAs(err, devicegateway.NeverSent) {
			*sent = true
			return err
		}
	}
	return errAway
}

// answered is what the device replied, or nil when it did not yet. A reply that
// promises another one is also a reply, except from an MCP server.
func (c *call) answered(result devicegateway.Result) *js.Object {
	if result.Status != "completed" && (result.Status != "pending" || c.mcp()) || len(result.Result) == 0 {
		return nil
	}
	body, err := js.Parse(string(result.Result))
	if err != nil || js.AsObject(body) == nil {
		return nil
	}
	c.took = js.AsObject(body).Get("executionTimeMs")
	return normalized(js.AsObject(body))
}

// stopped ends a call whose context is over. Only a stop of the user ends it on
// the device too.
func (c *call) stopped(ctx context.Context, name devicegateway.Request, sent bool) error {
	if !errors.Is(context.Cause(ctx), engine.ErrStopped) {
		return ctx.Err()
	}
	if sent {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), stopTime)
		defer cancel()
		_, _ = c.Gateway.Cancel(ctx, name)
	}
	return engine.ErrStopped
}

// finished turns the answer of the device into the result of the tool.
func (c *call) finished(ctx context.Context, answer *js.Object, owner Enrollment) *js.Object {
	switch {
	case c.mcp():
		if js.Truthy(answer.Get("success")) {
			answer = answer.Without("error")
			switch state := answer.Get("state").(type) {
			case *js.Object, []any:
				// Go cannot serve the app of an MCP server.
				answer.Set("state", spread(state).Without("mcpApp"))
			default:
				if !js.Truthy(state) {
					answer.Delete("state")
				}
			}
			return answer
		}
		message := js.Or(answer.Get("error"), answer.Get("content"))
		return withoutReplay(js.Obj("content", answer.Get("content"), "error", js.Obj("code", "MCP_DEVICE_EXECUTION_ERROR", "message", message), "success", false))
	case c.identifier == browser && c.api == "screenshot":
		answer = c.storeScreenshot(ctx, answer)
	case c.identifier == localSystem:
		answer = c.outdated(answer)
		answer = c.knownFiles().collect(answer, c.id, c.scans())
		if c.api == "readFile" {
			answer = c.uploadImage(ctx, answer, owner)
		}
		if command, ok := c.command(); ok {
			host := js.Obj("deviceId", c.id, "kind", "device", "workspaceId", present(owner.WorkspaceID))
			answer = answer.With("state", withTask(answer.Get("state"), command, js.AsObject(c.args).Get("description"), host, millis(time.Now())))
		}
	case c.usesComputer():
		return withRepeatSignal(c.args, c.withCommands(ctx, withoutReplay(answer), owner))
	}
	return withoutReplay(answer)
}

// scans reports whether the device was asked for the files of a directory.
func (c *call) scans() bool {
	_, scans := c.localArguments(signIn{})
	return scans
}

func millis(at time.Time) float64 { return float64(at.UnixMilli()) }

// storeScreenshot puts a picture into the user's files, so that a model can see
// it and the database does not hold it. Without storage it stays as it is.
func (c *call) storeScreenshot(ctx context.Context, answer *js.Object) *js.Object {
	state := js.AsObject(answer.Get("state"))
	mediaType, data := image(js.AsString(state.Get("dataUrl")))
	if mediaType == "" || answer.Get("success") == false {
		return answer
	}
	stored := c.onHost(ctx, "save_generated_image", js.Obj("data", data, "mimeType", mediaType))
	file, err := js.Parse(stored.GetStateJson())
	id := js.AsString(js.AsObject(file).Get("fileId"))
	if !stored.GetSuccess() || err != nil || id == "" {
		return answer
	}
	url := js.AsObject(file).Get("url")
	return answer.With(
		"content", "Screenshot captured and stored as file "+id+". Cite that id when a tool asks for a fileId.",
		"state", state.Without("dataUrl").Set("images", []any{js.Obj("fileId", id, "mediaType", mediaType, "url", url)}).Set("url", url),
	)
}

var notUploaded = js.MustRegexp(`^\[Image: [^\n]*\] \(upload unavailable`, false)

// uploadImage shows the model a picture that a managed device may not upload
// itself. Without it the text of the device stays.
func (c *call) uploadImage(ctx context.Context, answer *js.Object, owner Enrollment) *js.Object {
	args, _ := c.localArguments(signIn{})
	path, _ := args.Get("path").(string)
	state := js.AsObject(answer.Get("state"))
	content, _ := state.Get("content").(string)
	if images, _ := js.AsArray(state.Get("images")); !js.Truthy(answer.Get("success")) || path == "" || len(images) > 0 || !notUploaded.Test(content) {
		return answer
	}
	uploaded := c.onHost(ctx, "upload_device_image", js.Obj(
		"cwd", args.Get("cwd"), "deviceId", c.id, "deviceWorkspaceId", present(owner.WorkspaceID), "path", path,
		"result", js.Obj("content", answer.Get("content"), "state", state, "success", true),
	))
	shown, err := js.Parse(uploaded.GetStateJson())
	if !uploaded.GetSuccess() || err != nil || js.AsObject(shown) == nil {
		return answer
	}
	return answer.With("content", uploaded.GetContent(), "state", shown)
}

// onHost runs an internal call of LobeHub Server and returns nil when it fails.
func (c *call) onHost(ctx context.Context, api string, args *js.Object) (result *agentruntimev1.ToolResult) {
	ctx, cancel := context.WithTimeout(ctx, hostTime)
	defer cancel()
	request := proto.CloneOf(c.request)
	request.DispatchId += "/" + api
	request.Internal, request.Identifier, request.ApiName, request.ArgumentsJson = true, engine.InternalTool, api, string(js.Stringify(args))
	request.ManifestJson, request.Source, request.AnswerJson, request.Continuation = "", "builtin", "", nil
	request.DeadlineMs = time.Now().Add(hostTime).UnixMilli()
	receive := func(event *agentruntimev1.ExecuteToolEvent) error {
		if event.GetResult() != nil {
			result = event.GetResult()
		}
		return nil
	}
	for wait := leastWait; ; wait *= 2 {
		err := c.Host.ExecuteTool(ctx, request, receive)
		// The same request may be sent again while no server took it.
		if err == nil || connect.CodeOf(err) != connect.CodeUnavailable || wait > mostWait {
			return result
		}
		select {
		case <-ctx.Done():
			return result
		case <-time.After(wait):
		}
	}
}

func (c *call) limit() int {
	if limit, _ := c.device.Get("resultMaxLength").(float64); limit > 0 {
		return int(limit)
	}
	return defaultLimit
}

// fit keeps the text of a result within the limit of the run. The model can
// read the rest where the host archived it.
func (c *call) fit(ctx context.Context, content string) string {
	if js.Units(content) <= c.limit() {
		return content
	}
	if archived := c.onHost(ctx, "archive_tool_result", js.Obj("apiName", c.api, "content", content, "identifier", c.identifier)); archived.GetSuccess() && archived.GetContent() != "" {
		return archived.GetContent()
	}
	return agentruntime.TruncateToolResult(content, c.limit())
}

// settled is the event of a result as the model and the database get it.
func (c *call) settled(ctx context.Context, result *js.Object) *agentruntimev1.ExecuteToolEvent {
	if !js.Truthy(result.Get("success")) {
		result = agentruntime.SettleFailedTool(result)
	}
	return c.event(result.With("content", c.fit(ctx, js.AsString(result.Get("content")))), js.Obj())
}

func (c *call) event(result, metadata *js.Object) *agentruntimev1.ExecuteToolEvent {
	now := time.Now()
	text := func(key string) string {
		if value := result.Get(key); !js.IsUndefined(value) {
			return string(js.Stringify(value))
		}
		return ""
	}
	took := js.Coalesce(result.Get("executionTime"), float64(now.Sub(c.began).Milliseconds()))
	if own, ok := c.took.(float64); ok {
		metadata.Set("deviceExecutionTime", own)
	}
	return &agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
		DispatchId: c.dispatch, Content: js.AsString(result.Get("content")), StateJson: text("state"), ErrorJson: text("error"),
		Success: js.Truthy(result.Get("success")), StartedAtMs: c.began.UnixMilli(), FinishedAtMs: now.UnixMilli(),
		MetadataJson: string(js.Stringify(metadata.Set("attempts", 1.0).Set("executionTime", took))),
	}}}
}
