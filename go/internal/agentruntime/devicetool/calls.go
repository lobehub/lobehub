package devicetool

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	localSystem = "lobe-local-system"
	browser     = "lobe-browser"
	computerUse = store.ComputerUse
	deviceMCP   = "lobe-device-mcp"
	devicePick  = "lobe-remote-device"
	documents   = "lobe-agent-documents"

	// ticketLabel separates the proofs of device MCP calls from others that
	// are made with the same key.
	ticketLabel = "lobehub.agentruntime.v1.device-mcp"
)

// The calls of the builtin device tools. A run may offer fewer of them.
var builtins = map[string][]string{
	localSystem: {"readFile", "searchFiles", "moveFiles", "writeFile", "editFile", "runCommand", "executeCode", "getCommandOutput", "killCommand", "grepContent", "globFiles"},
	browser:     {"navigate", "snapshot", "click", "fill", "press", "scroll", "setViewport", "screenshot", "readPage", "listTabs", "switchTab", "closeTab"},
	computerUse: {"runCommand"},
	// A call from before the tool had its name.
	store.FormerComputerUse: {"runCommand"},
}

// directoryKey is the argument that carries the working directory. Other calls
// take none.
var directoryKey = map[string]string{
	"editFile": "cwd", "executeCode": "cwd", "moveFiles": "cwd", "readFile": "cwd", "runCommand": "cwd", "writeFile": "cwd",
	"globFiles": "scope", "grepContent": "scope", "searchFiles": "scope",
}

// facts are what the engine tells about a run and its device.
type facts struct {
	turn, dispatch  string
	identifier, api string
	scope           *agentruntimev1.TurnScope
	// id and directory name the device and where it works. Both may be empty.
	id, directory string
	device, step  *js.Object
	manifest      *js.Object
	// args are the parsed arguments, usually an object.
	args any
}

func (f *facts) mcp() bool { return builtins[f.identifier] == nil }

func (f *facts) usesComputer() bool { return store.CurrentTool(f.identifier) == computerUse }

// programs are the kinds that the call may go to when several programs of a
// device are connected, or nil for any. The desktop app comes first for all but
// files and commands. Whether `lh connect` can stand in for it depends on how it
// was started, which the host asks it: Go leaves the call to the host then.
func (f *facts) programs() []string {
	if f.identifier == localSystem {
		return nil
	}
	return []string{"desktop"}
}

// runs reports whether the call is one of a shell command.
func (f *facts) runs() bool { return f.identifier == localSystem && f.api == "runCommand" }

// command is the text of a shell command.
func (f *facts) command() (string, bool) {
	text, ok := js.AsObject(f.args).Get("command").(string)
	return text, ok && f.runs()
}

// spawns reports whether the call starts a process that the model wrote: a shell
// command, or a snippet of code, which the device starts through the same shell.
func (f *facts) spawns() bool {
	_, command := f.command()
	return command || f.identifier == localSystem && f.api == "executeCode"
}

// spread is `{...value}`.
func spread(value any) *js.Object {
	if o := js.AsObject(value); o != nil {
		return o.Clone()
	}
	out := js.Obj()
	items, _ := js.AsArray(value)
	if text, ok := value.(string); ok {
		for _, unit := range js.ToUnits(text) {
			items = append(items, js.FromUnits([]uint16{unit}))
		}
	}
	for i, item := range items {
		out.Set(js.String(float64(i)), item)
	}
	return out
}

func present(text string) any {
	if text == "" {
		return js.Undefined
	}
	return text
}

// required lists the parameters a call cannot do without.
func (f *facts) required() []any {
	apis, _ := js.AsArray(f.manifest.Get("api"))
	at := slices.IndexFunc(apis, func(api any) bool { return js.AsObject(api).Get("name") == f.api })
	if at < 0 {
		return nil
	}
	required, _ := js.AsArray(js.AsObject(js.AsObject(apis[at]).Get("parameters")).Get("required"))
	return required
}

// answer settles the calls that need no device, or returns nil. It parses the
// arguments first, as every tool does.
func (f *facts) answer(arguments string) *js.Object {
	if required := f.required(); !f.mcp() && js.Trim(arguments) == "" && len(required) > 0 {
		return emptyArguments(required)
	}
	if wrong := badArguments(arguments); wrong != nil {
		return wrong
	}
	switch barred := f.barred(); {
	case barred && f.mcp():
		return mcpNotShared(f.identifier)
	case barred:
		return notShared(f.identifier, f.api)
	case f.id == "" && f.usesComputer():
		return failure("Error", "activeDeviceId is required for AUV device proxy execution")
	case f.id != "" && f.identifier == browser && f.scope.GetAgentId() == "":
		return failure("Error", "agentId is required for Browser device proxy execution")
	case f.id != "" && f.identifier == browser && f.scope.GetTopicId() == "":
		return failure("Error", "topicId is required for Browser device proxy execution")
	}
	if f.mcp() {
		return nil
	}
	if f.id == "" {
		return noDevice(slices.Contains(texts(f.device.Get("knownToolIds")), devicePick))
	}
	if f.identifier != localSystem {
		return nil
	}
	if command, ok := f.command(); ok {
		if found := findSearch(command, f.directory); found != nil {
			return found.refuse(f.directory)
		}
	}
	switch f.args.(type) {
	case string, float64, bool:
		return failure("TypeError", "Cannot use 'in' operator to search for '"+scanKey+"' in "+js.ToString(f.args))
	}
	return nil
}

// signIn lets `lh` on a device act for the run.
type signIn struct{ token, server string }

// environment tells `lh` on the device what it runs for.
func (f *facts) environment(as signIn) *js.Object {
	env := js.Obj()
	if as.token != "" {
		env.Set("LOBEHUB_JWT", as.token).Set("LOBEHUB_SERVER", as.server)
	}
	for _, pair := range [][2]string{
		{"LOBEHUB_WORKSPACE_ID", f.scope.GetWorkspaceId()}, {"LOBEHUB_OPERATION_ID", f.turn}, {"LOBEHUB_TOPIC_ID", f.scope.GetTopicId()},
		{"LOBEHUB_AGENT_ID", f.scope.GetAgentId()}, {"LOBEHUB_DEVICE_ID", f.id},
		{"LOBEHUB_MODEL", js.AsString(f.step.Get("model"))}, {"LOBEHUB_PROVIDER", js.AsString(f.step.Get("provider"))},
	} {
		if pair[1] != "" {
			env.Set(pair[0], pair[1])
		}
	}
	return env
}

// localArguments are what the device gets for a local system call. The model
// sets neither the directory nor the sandbox: `cwd` would also move the base of
// a scope that was approved as relative.
func (f *facts) localArguments(as signIn) (args *js.Object, scans bool) {
	args = spread(f.args).Without("cwd", scanKey)
	if key := directoryKey[f.api]; key != "" && f.directory != "" {
		if given := args.Get(key); key == "cwd" || js.Nullish(given) || given == "." {
			args.Set(key, f.directory)
		}
	}
	if f.spawns() {
		args = args.Without("sandboxRoot").Set("topicId", present(f.scope.GetTopicId())).Set("agentId", present(f.scope.GetAgentId()))
		args.Set("env", f.environment(as).Assign(spread(args.Get("env"))))
		if fenced, ok := f.device.Get("sandbox").(bool); ok {
			args.Set("sandbox", fenced)
			if fenced {
				args.Set("sandboxNetwork", f.device.Get("sandboxNetwork") == true)
			}
		}
	}
	known := f.knownFiles()
	// Behind a fence the files are the visitor's own or what the owner shares,
	// and neither is the project of the run.
	if f.fence() != nil || !known.isNew(f.api, args, f.directory) {
		return args, false
	}
	return args.Set(scanKey, js.Obj("knownDirs", values(known.directories))), true
}

// ticket lets the device redeem the call for the MCP server and its
// credentials. It is good for one dispatch on one device until it expires.
func (f *facts) ticket(key []byte, expires int64) *js.Object {
	mac := hmac.New(sha256.New, key)
	mac.Write(js.Stringify([]any{ticketLabel, f.turn, f.dispatch, f.dispatch, f.id, float64(expires)}))
	return js.Obj("actionId", f.dispatch, "dispatchId", f.dispatch, "expiresAtMs", float64(expires), "proof", hex.EncodeToString(mac.Sum(nil)))
}

// deviceCall is what the device is asked to do.
type deviceCall struct {
	identifier, api string
	arguments       any
}

func (c *call) deviceCall(ctx context.Context) deviceCall {
	what := c.plainCall(ctx)
	if c.fence() != nil {
		return c.behind(what)
	}
	return what
}

func (c *call) plainCall(ctx context.Context) deviceCall {
	switch {
	case c.identifier == browser:
		args := spread(c.args).Set("__agentId", c.scope.GetAgentId()).Set("__topicId", c.scope.GetTopicId())
		return deviceCall{browser, c.api, args}
	case c.usesComputer():
		// Devices match this name exactly.
		return deviceCall{store.FormerComputerUse, c.api, c.args}
	case c.mcp():
		return deviceCall{deviceMCP, "execute", c.ticket(c.MCPKey, c.until.UnixMilli())}
	}
	var as signIn
	if c.spawns() && c.scope.GetVisitor() == nil {
		as = c.signedIn(ctx)
	}
	args, _ := c.localArguments(as)
	return deviceCall{localSystem, c.api, args}
}

// normalized reads an answer of the device. One that fails with nothing to say
// shows its error to the model.
func normalized(data *js.Object) *js.Object {
	content, failure := data.Get("content"), data.Get("error")
	text, ok := content.(string)
	if !ok && !js.Nullish(content) {
		text = string(js.Stringify(content))
	}
	if text == "" {
		text = js.AsString(failure)
	}
	return js.Obj("content", text, "error", failure, "state", data.Get("state"), "success", js.Coalesce(data.Get("success"), true))
}

// withoutReplay marks a failure as final. The device may be running the call,
// and words such as "timed out" would make it run again.
func withoutReplay(result *js.Object) *js.Object {
	if js.Truthy(result.Get("success")) {
		return result
	}
	failure := js.AsObject(result.Get("error"))
	if text, ok := result.Get("error").(string); ok {
		failure = js.Obj("message", text)
	}
	result = result.With("error", failure.With("kind", "stop"))
	if data := js.AsObject(result.Get("errorData")); data != nil {
		result.Set("errorData", data.With("kind", "stop"))
	}
	return result
}

// failure is a result of a tool that threw.
func failure(name, message string) *js.Object {
	return js.Obj("content", message, "error", thrown(name, message), "success", false)
}

// image splits a data URL that holds a picture.
func image(url string) (mediaType, data string) {
	head, data, ok := strings.Cut(url, ";base64,")
	mediaType = strings.TrimPrefix(head, "data:")
	if !ok || mediaType == head || data == "" || strings.ContainsAny(data, "\n\r\u2028\u2029") || !imageType.Test(mediaType) {
		return "", ""
	}
	return mediaType, data
}

var imageType = js.MustRegexp(`^image\/[\w.+-]+$`, false)
