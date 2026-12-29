package devicetool

import (
	"strings"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// fencedAPI carries a call of a share visitor on a cloud machine. The name is
// one of its own, so that a client that does not know the fence refuses it.
const fencedAPI = "runVisitorFencedTool"

// fence says that a share visitor works on one cloud machine, in a directory of
// their own, or is nil. The host decides it. A worker from before the fence
// takes such a visitor for one without a device, and runs nothing.
func (f *facts) fence() *js.Object { return js.AsObject(f.device.Get("visitorFence")) }

// barred reports whether the run is for a visitor who may not use the tool. The
// browser, Computer Use and MCP servers act on the machine itself, where no
// fence holds them.
func (f *facts) barred() bool {
	visitor := f.scope.GetVisitor()
	switch {
	case visitor == nil:
		return false
	case f.fence() != nil:
		return f.identifier != localSystem
	}
	return !visitor.GetCanUseDevice()
}

// opens reports whether the device is one the run may use: for a visitor the
// one with their fence, or without a fence the owner's own computers. It
// follows `resolveVisitorDeviceRoute`.
func (f *facts) opens(device store.Device, known bool) bool {
	if f.scope.GetVisitor() == nil {
		return true
	}
	if fence := f.fence(); fence != nil {
		return fence.Get("deviceId") == f.id
	}
	return known && !device.Managed
}

// behind puts a call behind the fence. The sandbox of the owner is for the
// owner's runs, and could not start in there.
func (f *facts) behind(what deviceCall) deviceCall {
	fence := f.fence()
	arguments := js.AsObject(what.arguments).Without("sandbox", "sandboxNetwork", "sandboxRoot")
	return deviceCall{what.identifier, fencedAPI, js.Obj(
		"apiName", what.api, "arguments", string(js.Stringify(arguments)),
		"fence", js.Obj("agentId", fence.Get("agentId"), "sharedPaths", fence.Get("sharedPaths"), "visitorUserId", fence.Get("visitorUserId")),
	)}
}

func refusedForVisitor(message string) *js.Object {
	return js.Obj("content", message, "error", "SHARE_GATE_BLOCKED", "success", false)
}

func notOpen() *js.Object {
	return refusedForVisitor("This device is not open to visitors of this shared Agent. Nothing was run. Do not retry; answer without it.")
}

// outdated explains the answer of a client that does not know the fence.
func (f *facts) outdated(answer *js.Object) *js.Object {
	if text, _ := answer.Get("error").(string); f.fence() == nil || !strings.Contains(text, "Unknown tool API") {
		return answer
	}
	return refusedForVisitor("The Agent owner's cloud machine must be updated before it can run anything for visitors. Nothing was run. Do not retry; tell the user that the Agent's owner has to update the machine.")
}
