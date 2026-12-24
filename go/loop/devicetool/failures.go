package devicetool

import (
	"fmt"

	"github.com/lobehub/lobehub/go/agent/js"
)

const (
	reconnectHint = "Tell the user to check that the LobeHub desktop app (or the `lh` CLI) is running and shows as connected."

	// The answer of the TypeScript gateway, which the model reads after the
	// explanation.
	timeoutBody = `{"content":"工具调用超时（%ss）","error":"TIMEOUT","success":false}`
)

// failed is a result whose text and error say the same.
func failed(code, message string) *js.Object {
	return js.Obj("content", message, "error", js.Obj("code", code, "message", message), "success", false)
}

// gatewayFailure explains an answer of the device gateway that is no result.
// The status is the one HTTP clients of the gateway get.
func gatewayFailure(status int, body string) *js.Object {
	code, text := "DEVICE_GATEWAY_REJECTED", fmt.Sprintf("The device gateway rejected this tool call (HTTP %d). The request never reached the device. Re-check the arguments before retrying; an identical retry will fail the same way.", status)
	switch status {
	case 404:
		code, text = "DEVICE_NOT_FOUND", "The gateway has no connected device matching this tool call's target (gateway responded HTTP 404). The device was never registered, or it disconnected and its session was dropped. Re-resolve the target device (list the online devices and activate one) before retrying. If none is online, stop retrying. "+reconnectHint
	case 504:
		code, text = "DEVICE_RESPONSE_TIMEOUT", "The device received this tool call but did not answer before the deadline (gateway responded HTTP 504). The work may still be running on the device, so do NOT blindly repeat anything that writes or has side effects — first check the current state (re-read the file, list the directory, or check the process) and retry only if the change clearly did not happen and the operation is safe to repeat. Long-running commands should be started in the background and polled instead."
	}
	detail := js.Trim(body)
	if detail == "" {
		return js.Obj("content", text, "error", fmt.Sprintf("%s (HTTP %d)", code, status), "success", false)
	}
	return js.Obj("content", text+"\n\nGateway detail: "+detail, "error", detail, "success", false)
}

func timedOut(millis float64) *js.Object {
	return gatewayFailure(504, fmt.Sprintf(timeoutBody, js.String(max(millis, leastTime)/1000)))
}

// gone explains that the run may not use its device anymore.
func gone(device, workspace string) *js.Object {
	data := js.Obj("code", "DEVICE_NOT_FOUND", "deviceId", device, "retryable", true)
	if workspace == "" {
		return gatewayFailure(404, "DEVICE_NOT_FOUND").Set("errorData", data.Set("scope", "personal"))
	}
	return js.Obj(
		"content", "The workspace device is no longer registered or visible for this run.", "error", "DEVICE_NOT_FOUND",
		"errorData", data.Set("scope", "workspace").Set("workspaceId", workspace), "success", false,
	)
}

func noDevice(label string, canPick bool) *js.Object {
	recovery := "This conversation is locked to a specific device that is currently offline — the device picker is not available, and this run continues in the cloud sandbox without it. Do not retry device tools in this run. Tell the user to reconnect that device (open the desktop application, or run `lh connect`) and send a new message — the next run attaches it — or to pick another device or the cloud sandbox in the composer's device switcher."
	if canPick {
		recovery = "Call lobe-remote-device.listOnlineDevices to refresh the device list, then activateDevice with an online device id. The activation takes effect on the NEXT step — after it succeeds, retry this call. If no device is online, tell the user to connect the desktop application or cli."
	}
	return failed("NO_ACTIVE_DEVICE", "No active device for "+label+" execution. "+recovery)
}

func notShared(identifier, api string) *js.Object {
	return js.Obj(
		"content", "The tool API "+identifier+":"+api+" is not available in this shared conversation.",
		"error", js.Obj("code", "SHARE_GATE_BLOCKED", "message", "Tool call blocked by agent share gate"), "success", false,
	)
}

func mcpNotShared(server string) *js.Object {
	return failed("SHARE_GATE_BLOCKED", "MCP server '"+server+"' runs on the agent owner's own machine and is not available in shared conversations.")
}

// turnedOff is what the model reads about a tool that the user turned off. It
// counts as an answer, not as a failure.
func turnedOff(api string) *js.Object {
	text := "The tool \"" + api + "\" has been disabled by the user and cannot be executed. Please inform the user that this tool is currently disabled and can be re-enabled in Settings > Connectors."
	return js.Obj("content", text, "executionTime", 0.0, "state", js.Obj("content", []any{js.Obj("text", text, "type", "text")}, "isError", false), "success", true)
}

func emptyArguments(required []any) *js.Object {
	return failed("EMPTY_ARGUMENTS", "The tool call arrived with an empty arguments string, so the tool was not invoked. The arguments were either not generated or lost in transit before reaching the tool. Resend the call with the complete JSON arguments, including the required parameters: "+js.Join(required, ", ")+".")
}

// truncation says where a JSON text breaks off, or is empty for one that is
// complete and wrong.
func truncation(text string) string {
	braces, brackets := 0, 0
	inString, escaped := false, false
	for _, c := range text {
		switch {
		case escaped:
			escaped = false
		case inString:
			escaped, inString = c == '\\', c != '"'
		case c == '"':
			inString = true
		case c == '{':
			braces++
		case c == '}':
			braces--
		case c == '[':
			brackets++
		case c == ']':
			brackets--
		}
	}
	switch {
	case inString:
		return "unterminated string"
	case braces > 0:
		return fmt.Sprintf("%d unclosed '{'", braces)
	case brackets > 0:
		return fmt.Sprintf("%d unclosed '['", brackets)
	}
	return ""
}

// badArguments refuses arguments that are no JSON, or is nil.
func badArguments(text string) *js.Object {
	if js.Trim(text) == "" {
		return nil
	}
	if _, err := js.Parse(text); err == nil {
		return nil
	}
	code, message := "INVALID_JSON_ARGUMENTS", "The tool call arguments string is not valid JSON and could not be parsed, so the tool was not invoked. Fix the JSON syntax and try again."
	if reason := truncation(text); reason != "" {
		code, message = "TRUNCATED_ARGUMENTS", "The tool call arguments JSON appears to be truncated ("+reason+"), so the tool was not invoked. The output was cut off before the call was complete, either because the output length limit was reached or because the response stream was interrupted; the cause cannot be determined here, so do not tell the user it was a specific limit or setting. If the arguments carry large content, split it into smaller pieces across several calls. Do not resend the same truncated arguments."
	}
	return failed(code, message).Set("content", message+"\n\nThe received arguments string was:\n"+text)
}
