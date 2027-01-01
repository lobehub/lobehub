package devicetool

import (
	"slices"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const closed = "This device is not open to visitors of this shared Agent. Nothing was run. Do not retry; answer without it."

// fenced is a call for a share visitor whom the owner lets work on one cloud
// machine. The scope keeps such a visitor off the owner's own computers.
func fenced(identifier, api, arguments, device string, facts ...any) *agentruntimev1.ExecuteToolRequest {
	fence := js.Obj("agentId", "agt_shared", "deviceId", device, "sharedPaths", []any{"/data"}, "visitorUserId", "bob")
	call := request(identifier, api, arguments, slices.Concat([]any{"visitorFence", fence}, facts)...)
	call.Scope.Visitor = &agentruntimev1.Visitor{UserId: "bob", ShareId: "share"}
	return call
}

// Every local system call of such a visitor goes out under the name of the
// fence, which a client that does not know it refuses to run.
func TestAVisitorOnACloudMachineWorksBehindTheFence(t *testing.T) {
	for api, one := range map[string]struct{ arguments, want string }{
		"readFile":         {`{"path":"a"}`, `{"path":"a","cwd":"/work"}`},
		"writeFile":        {`{"path":"a","content":"b"}`, `{"path":"a","content":"b","cwd":"/work"}`},
		"editFile":         {`{"file_path":"a"}`, `{"file_path":"a","cwd":"/work"}`},
		"moveFiles":        {`{"items":[]}`, `{"items":[],"cwd":"/work"}`},
		"searchFiles":      {`{"keywords":"a"}`, `{"keywords":"a","scope":"/work"}`},
		"grepContent":      {`{"pattern":"a"}`, `{"pattern":"a","scope":"/work"}`},
		"globFiles":        {`{"pattern":"a"}`, `{"pattern":"a","scope":"/work"}`},
		"getCommandOutput": {`{"shell_id":"s"}`, `{"shell_id":"s"}`},
		"killCommand":      {`{"shell_id":"s"}`, `{"shell_id":"s"}`},
		"runCommand": {`{"command":"cat other/a","sandbox":false,"sandboxRoot":"/"}`, `{"command":"cat other/a","topicId":"tpc","agentId":"agt",` +
			`"env":{"LOBEHUB_OPERATION_ID":"op1","LOBEHUB_TOPIC_ID":"tpc","LOBEHUB_AGENT_ID":"agt","LOBEHUB_DEVICE_ID":"laptop"},"cwd":"/work"}`},
		"executeCode": {`{"code":"print(1)","sandbox":false,"sandboxRoot":"/"}`, `{"code":"print(1)","topicId":"tpc","agentId":"agt",` +
			`"env":{"LOBEHUB_OPERATION_ID":"op1","LOBEHUB_TOPIC_ID":"tpc","LOBEHUB_AGENT_ID":"agt","LOBEHUB_DEVICE_ID":"laptop"},"cwd":"/work"}`},
	} {
		t.Run(api, func(t *testing.T) {
			w := newWorld(t)
			w.access.managed = true
			l := w.connect()
			// The owner's own sandbox is for the owner's runs.
			done := w.start(t.Context(), fenced(localSystem, api, one.arguments, "laptop", "sandbox", true, "sandboxNetwork", true))
			got := l.next("tool_call_request")
			if got.ToolCall.APIName != "runVisitorFencedTool" || got.ToolCall.Identifier != localSystem {
				t.Fatalf("sent %+v", got.ToolCall)
			}
			envelope, _ := js.Parse(got.ToolCall.Arguments)
			call := js.AsObject(envelope)
			if call.Get("apiName") != api || string(js.Stringify(call.Get("fence"))) != `{"agentId":"agt_shared","sharedPaths":["/data"],"visitorUserId":"bob"}` {
				t.Errorf("sent %s", got.ToolCall.Arguments)
			}
			inner, _ := js.Parse(js.AsString(call.Get("arguments")))
			want, _ := js.Parse(one.want)
			if js.StableDigest(inner) != js.StableDigest(want) {
				t.Errorf("sent %s\nnot  %s", js.Stringify(inner), js.Stringify(want))
			}
			l.answer(got.RequestID, `{"content":"text","success":true}`)
			expect(t, <-done, "text", true, "")
		})
	}
}

// Nothing reaches a device in another way than behind the fence.
func TestNothingOfAVisitorGoesAroundTheFence(t *testing.T) {
	server := fenced("tools", "run", `{}`, "laptop")
	server.Source = "mcp"
	own := request(localSystem, "readFile", `{"path":"a"}`)
	own.Scope.Visitor = &agentruntimev1.Visitor{UserId: "bob", CanUseDevice: true}
	late := fenced(localSystem, "runCommand", `{"command":"ls"}`, "laptop")
	late.RuntimeJson = strings.Replace(late.RuntimeJson, `"deviceId":"laptop"`, `"deviceId":""`, 1)
	for name, one := range map[string]struct {
		call    *agentruntimev1.ExecuteToolRequest
		content string
	}{
		"another device":           {fenced(localSystem, "readFile", `{"path":"a"}`, "other"), closed},
		"a fence without a device": {late, closed},
		"the browser":              {fenced(browser, "navigate", `{"url":"https://a.test"}`, "laptop"), "The tool API lobe-browser:navigate is not available in this shared conversation."},
		"Computer Use":             {fenced(computerUse, "runCommand", `{"command":"ls"}`, "laptop"), "The tool API builtin-computer-use:runCommand is not available in this shared conversation."},
		"an MCP server":            {server, "MCP server 'tools' runs on the agent owner's own machine and is not available in shared conversations."},
		// The owner opened a computer of their own, and then the agent moved.
		"a cloud machine without a fence": {own, closed},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.access.managed = true
			w.connect()
			expect(t, w.run(one.call), one.content, false, "SHARE_GATE_BLOCKED")
			w.sent(0)
			if len(w.hosted) != 0 {
				t.Errorf("the host got %v", w.hosted)
			}
		})
	}
}

// The next attempt builds the call anew, and must build the same one.
func TestAnotherWorkerKeepsTheFence(t *testing.T) {
	w := newWorld(t)
	w.access.managed = true
	call := fenced(localSystem, "readFile", `{"path":"a"}`, "laptop")
	c, err := w.runner().read(call)
	if err != nil {
		t.Fatal(err)
	}
	// Somebody was about to send it and never did.
	if err := c.take(t.Context(), c.mine(c.name(Enrollment{UserID: "alice"}))); err != nil {
		t.Fatal(err)
	}
	l := w.connect()
	done := w.start(t.Context(), call)
	got := l.next("tool_call_request")
	if got.ToolCall.APIName != "runVisitorFencedTool" {
		t.Errorf("sent %+v", got.ToolCall)
	}
	l.answer(got.RequestID, `{"content":"text","success":true}`)
	expect(t, <-done, "text", true, "")
}

func TestAClientWithoutTheFenceRunsNothing(t *testing.T) {
	w := newWorld(t)
	w.access.managed = true
	l := w.connect()
	done := w.start(t.Context(), fenced(localSystem, "runCommand", `{"command":"ls"}`, "laptop"))
	l.answer(l.next("tool_call_request").RequestID, `{"content":"","error":"Unknown tool API: runVisitorFencedTool","success":false}`)
	expect(t, <-done, "The Agent owner's cloud machine must be updated before it can run anything for visitors. Nothing was run. Do not retry; tell the user that the Agent's owner has to update the machine.", false, "SHARE_GATE_BLOCKED")
}
