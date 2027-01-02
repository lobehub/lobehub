package devicetool

import (
	"fmt"
	"math"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// A command can outlive its call. The device then promises to report its end,
// and the run waits without anyone holding the line.
const shellTime = 30 * 60 * 1000

func exitCode(state *js.Object) any {
	if code, ok := js.Coalesce(state.Get("exitCode"), state.Get("exit_code")).(float64); ok {
		return code
	}
	return js.Undefined
}

// withTask adds the card of a command that goes on in the background.
func withTask(state any, command, description, host any, now float64) any {
	s := js.AsObject(state)
	id := js.AsString(js.Coalesce(s.Get("commandId"), s.Get("shell_id")))
	if id == "" || js.Truthy(s.Get("error")) || s.Get("success") == false || !js.IsUndefined(exitCode(s)) ||
		s.Get("isBackground") != true && s.Get("running") != true {
		return state
	}
	files := js.AsObject(js.Coalesce(s.Get("outputFiles"), s.Get("output_files")))
	output := any(js.Undefined)
	if path := js.AsString(js.AsObject(files.Get("stdout")).Get("path")); path != "" {
		output = path
	}
	if own := js.Trim(js.AsString(description)); own != "" {
		command = own
	}
	return s.With("backgroundTask", js.Obj(
		"description", command, "host", host, "outputFile", output, "startedAt", now, "status", "running",
		"taskId", id, "taskType", "shell", "toolName", "runCommand",
	))
}

var (
	shellNotFound  = js.MustRegexp(`shell id .* not found`, true)
	shellElsewhere = js.MustRegexp(`shell id .* belongs to another running`, true)
)

// settleTask closes the card of a background command that ended with a state.
func settleTask(task *js.Object, state *js.Object, now float64) *js.Object {
	if task.Get("status") != "running" {
		return task
	}
	failure, code, signal := js.AsString(state.Get("error")), exitCode(state), js.AsString(state.Get("signal"))
	if shellElsewhere.Test(failure) || state.Get("running") == true ||
		!isBool(state.Get("running")) && js.IsUndefined(code) && failure == "" {
		// Nothing is known but that it ended.
		failure, code, signal = "", js.Undefined, ""
	}
	settled := task.With("endedAt", now)
	status := "completed"
	switch {
	case shellNotFound.Test(failure):
		status = "interrupted"
	case signal != "":
		status = "stopped"
	case failure != "", !js.IsUndefined(code) && code != 0.0:
		status = "failed"
	}
	if failure != "" {
		settled.Set("error", failure)
	}
	if !js.IsUndefined(code) {
		settled.Set("exitCode", code)
	}
	return settled.Set("status", status)
}

func isBool(value any) bool { _, ok := value.(bool); return ok }

// watchedShell is the ID of a command that outlived its call and whose end the
// device reports, or empty. One started in the background is answered with its
// ID at once: the model asked for the handle, not for the end.
func watchedShell(state *js.Object) string {
	if state.Get("completionWatch") != true || js.Truthy(state.Get("error")) || !js.Nullish(state.Get("exitCode")) || state.Get("success") == false ||
		state.Get("isBackground") == true || state.Get("running") != true {
		return ""
	}
	return js.AsString(state.Get("commandId"))
}

// deferredError is the error of a late result in its stored form.
func deferredError(err any) any {
	if js.Nullish(err) {
		return js.Undefined
	}
	if e := js.AsObject(err); e != nil {
		if _, ok := e.Get("message").(string); ok {
			return e
		}
	}
	return js.Obj("message", js.ToString(err), "type", "device_error")
}

// endShell is the result of a command the run waited for. The answer is nil
// when the wait ran out. Card is the state of its row since.
func endShell(card, answer *js.Object, now float64) *js.Object {
	shell := js.AsObject(card.Get("asyncShell"))
	state := js.AsObject(answer.Get("state"))
	failure, code := deferredError(answer.Get("error")), state.Get("exitCode")
	number, exited := code.(float64)
	failed := answer == nil || answer.Get("success") == false || !js.IsUndefined(failure) || exited && number != 0
	var content string
	switch {
	case answer == nil:
		waited, which := "the configured wait", ""
		if minutes := js.Round(js.ToNumber(shell.Get("timeoutMs")) / 60_000); minutes != 0 && !math.IsNaN(minutes) {
			waited = js.String(minutes) + " minutes"
		}
		if id := js.AsString(shell.Get("commandId")); id != "" {
			which = " (shell_id: " + id + ")"
		}
		content = "Command did not finish within " + waited + which + ". It may still be running on the device — use getCommandOutput to check on it, or killCommand to stop it."
		failure = js.Obj("message", "Command did not finish within its wait window.", "type", "timeout")
	case js.Trim(js.AsString(answer.Get("content"))) != "":
		content = js.AsString(answer.Get("content"))
	case exited && number != 0:
		content = fmt.Sprintf("Command failed with exit code %s.", js.String(number))
	case !js.IsUndefined(failure):
		content = "Command failed: " + js.String(js.AsObject(failure).Get("message"))
	default:
		content = "Command completed."
	}
	status := "completed"
	if failed {
		status = "error"
	}
	shown := failure
	if answer == nil {
		shown = js.Undefined
	}
	settled := state.Clone().Set("commandId", shell.Get("commandId")).Assign(card).Assign(js.Obj(
		"error", shown, "exitCode", code, "finishedAt", js.ISOString(now), "status", status,
	))
	if task := js.AsObject(card.Get("backgroundTask")); task != nil && answer != nil {
		message := js.AsObject(failure).Get("message")
		settled.Set("backgroundTask", settleTask(task, state.Clone().Set("error", message), now))
	}
	// The run waited since the call was sent. A device knows of less, but a row
	// may not tell when the wait began.
	parked := now - js.ParseDate(js.AsString(shell.Get("startedAt")))
	if math.IsNaN(parked) {
		parked = 0
	}
	before, _ := shell.Get("waitedMs").(float64)
	own, _ := answer.Get("executionTimeMs").(float64)
	waited := max(max(0, parked)+before, own)
	return js.Obj("content", content, "error", failure, "executionTime", waited, "state", settled, "success", !failed)
}
