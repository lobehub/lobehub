package contextengine

import (
	"fmt"
	"slices"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func capture(n int) object {
	return js.Obj("content", fmt.Sprintf(`{"output":"/runs/%d.webp"}`, n), "id", fmt.Sprintf("capture-%d", n),
		"plugin", js.Obj("apiName", "screenshot", "identifier", computerUse),
		"pluginState", js.Obj("images", []any{js.Obj("mediaType", "image/webp", "url", fmt.Sprintf("https://app/f/%d.webp", n))},
			"output", js.Obj("artifacts", []any{js.Obj("file_path", fmt.Sprintf("/runs/%d.webp", n))})),
		"role", "tool", "tool_call_id", fmt.Sprintf("call-%d", n))
}

// One user turn followed by count steps, each ending in a capture.
func captureRun(count int) []any {
	messages := []any{js.Obj("content", "open the settings", "id", "user", "role", "user")}
	for i := range count {
		messages = append(messages, js.Obj("content", fmt.Sprintf("step %d", i), "id", fmt.Sprintf("step-%d", i), "role", "assistant"), capture(i))
	}
	return messages
}

func windowed(messages []any, staleTrim any) *state {
	e := &engine{params: params{staleTrim: staleTrim}}
	return e.windowScreenCaptures(&state{messages: messages, metadata: js.Obj()})
}

func attachedIDs(messages []any) []string {
	var ids []string
	for _, item := range messages {
		if message := obj(item); imageCount(message) > 0 {
			ids = append(ids, js.AsString(message.Get("id")))
		}
	}
	return ids
}

func stringify(messages []any) string { return string(js.Stringify(messages)) }

func TestScreenCapturesUnderTheWindowStay(t *testing.T) {
	for _, count := range []int{0, 1, 2, 5} {
		messages := captureRun(count)
		if got := windowed(messages, nil); stringify(got.messages) != stringify(messages) {
			t.Errorf("%d captures changed", count)
		}
	}
}

func TestScreenCaptureWindowMovesInBatches(t *testing.T) {
	for count, want := range map[int][]string{
		5:  {"capture-0", "capture-1", "capture-2", "capture-3", "capture-4"},
		6:  {"capture-4", "capture-5"},
		9:  {"capture-4", "capture-5", "capture-6", "capture-7", "capture-8"},
		10: {"capture-8", "capture-9"},
	} {
		if got := attachedIDs(windowed(captureRun(count), nil).messages); !slices.Equal(got, want) {
			t.Errorf("%d captures: %v", count, got)
		}
	}
}

func TestScreenCaptureWindowNeverMovesBack(t *testing.T) {
	trimmedBefore := map[string]bool{}
	for count := 0; count <= 20; count++ {
		messages := windowed(captureRun(count), nil).messages
		trimmed := map[string]bool{}
		for _, item := range messages {
			if message := obj(item); message.Get("role") == "tool" && imageCount(message) == 0 {
				trimmed[js.AsString(message.Get("id"))] = true
			}
		}
		for id := range trimmedBefore {
			if !trimmed[id] {
				t.Errorf("%d captures: %s is attached again", count, id)
			}
		}
		if live := len(attachedIDs(messages)); live > min(count, keepRecentCaptures+captureTrimBatchSize-1) || live < min(count, keepRecentCaptures) {
			t.Errorf("%d captures: %d attached", count, live)
		}
		trimmedBefore = trimmed
	}
}

func TestScreenCaptureWindowTrimsTheRunningTurn(t *testing.T) {
	got := windowed(captureRun(6), nil)
	first := obj(got.messages[2])
	if want := staleScreenCapture(computerUse, capture(0)); first.Get("content") != want ||
		want != "[screen capture trimmed — the screen may have changed since. Capture again if you need the current screen. The earlier image is still at /runs/0.webp.]" {
		t.Errorf("content %q", first.Get("content"))
	}
	if state := obj(first.Get("pluginState")); state.Get("images") != js.Undefined || state.Get("output") == nil {
		t.Errorf("pluginState %s", js.Stringify(state))
	}
	if report := string(js.Stringify(got.metadata.Get("screenCaptureWindow"))); report != `{"attachedCaptures":2,"captures":6,"trimmedMessages":4}` {
		t.Errorf("metadata %s", report)
	}
}

func TestScreenCaptureWindowLeavesOtherResults(t *testing.T) {
	other := capture(99).With("id", "other", "plugin", js.Obj("apiName", "readMessages", "identifier", "lobe-message"))
	failed := func(n int) any { return capture(n).With("pluginError", js.Obj("message", "denied")) }
	messages := append([]any{other, failed(100), failed(101)}, captureRun(5)...)
	if got := windowed(messages, nil); stringify(got.messages) != stringify(messages) {
		t.Error("other images or errors were trimmed or counted")
	}
}

func TestScreenCaptureWindowIsStable(t *testing.T) {
	messages := captureRun(13)
	first, second := windowed(messages, nil), windowed(messages, nil)
	again := windowed(first.messages, nil)
	if stringify(second.messages) != stringify(first.messages) || stringify(again.messages) != stringify(first.messages) {
		t.Error("the same history gave other bytes")
	}
	if n, _ := number(obj(again.metadata.Get("screenCaptureWindow")).Get("trimmedMessages")); n != 0 {
		t.Errorf("trimmed %v again", n)
	}
}

// A capture the stale trim already cut stays as it is, and still counts.
func TestScreenCaptureWindowKeepsStaleTrims(t *testing.T) {
	messages := captureRun(6)
	for _, at := range []int{2, 4} {
		message := obj(messages[at])
		messages[at] = message.With("content", staleScreenCapture(computerUse, message), "pluginState", obj(message.Get("pluginState")).With("images", js.Undefined))
	}
	got := windowed(messages, nil)
	for _, at := range []int{2, 4} {
		if string(js.Stringify(got.messages[at])) != string(js.Stringify(messages[at])) {
			t.Errorf("message %d changed", at)
		}
	}
	if stringify(got.messages) != stringify(windowed(captureRun(6), nil).messages) {
		t.Error("the cut moved")
	}
}

func TestScreenCaptureWindowIsOffWithStaleTrim(t *testing.T) {
	messages := captureRun(12)
	if got := windowed(messages, false); stringify(got.messages) != stringify(messages) {
		t.Error("trimmed while switched off")
	}
}
