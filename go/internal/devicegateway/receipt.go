package devicegateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
)

// validateResult checks a late result, which LobeHub takes in this shape only.
// A synchronous reply can request a completion watch. That intermediate
// observation must never overwrite a faster final callback.
func validateResult(raw json.RawMessage) (bool, bool) {
	var body map[string]json.RawMessage
	if len(raw) > maxWire || json.Unmarshal(raw, &body) != nil {
		return false, false
	}
	if success := string(body["success"]); success != "true" && success != "false" {
		return false, false
	}
	if content := body["content"]; len(content) == 0 || content[0] != '"' {
		return false, false
	}
	if elapsed := body["executionTimeMs"]; elapsed != nil {
		var ms *float64
		if json.Unmarshal(elapsed, &ms) != nil || ms == nil || *ms < 0 {
			return false, false
		}
	}
	var state map[string]json.RawMessage
	if json.Unmarshal(body["state"], &state) == nil && state["completionWatch"] != nil {
		flag := string(state["completionWatch"])
		return flag == "true", flag == "true" || flag == "false"
	}
	return false, true
}

// Match the host receipt identity. Only a duplicate needs decoding. The
// original evidence remains immutable even if the device measured a different
// duration on retry, or serialized nested objects in another order.
func sameReceipt(a, b json.RawMessage) bool {
	if bytes.Equal(a, b) {
		return true
	}
	var left, right map[string]any
	if json.Unmarshal(a, &left) != nil || json.Unmarshal(b, &right) != nil {
		return false
	}
	for _, key := range []string{"success", "content", "error", "state"} {
		if !reflect.DeepEqual(left[key], right[key]) {
			return false
		}
	}
	return true
}

// readReply takes every object that a device replies with. The caller fills in
// what an old device leaves out; without its reply the call would time out.
func readReply(raw json.RawMessage) (watch, ok bool) {
	var body map[string]json.RawMessage
	if len(raw) > maxWire || json.Unmarshal(raw, &body) != nil || body == nil {
		return false, false
	}
	var state map[string]json.RawMessage
	_ = json.Unmarshal(body["state"], &state)
	return string(state["completionWatch"]) == "true", true
}

func (h *Hub) receive(s *session, m envelope) {
	watch, ok := readReply(m.Result)
	if !ok || !validID(m.RequestID) {
		return
	}
	var result Result
	var epoch uint64
	err := h.update(s.Target, m.RequestID, func(r *record) error {
		// A device that lost its connection answers over the next one.
		if r.Target != s.Target || r.SessionEpoch > s.SessionEpoch || !r.validDelegation(m.Result, watch) {
			return errConflict
		}
		epoch = r.SessionEpoch
		if r.Outcome.Status == "unknown" {
			r.Outcome = Result{Status: "completed", Result: m.Result}
			r.Direct = !watch
			if watch {
				r.Outcome.Status = "pending"
			}
		}
		result = r.Outcome
		return nil
	})
	if err != nil {
		return
	}
	h.resolve(pendingDispatch{s.Target, epoch, m.RequestID}, result)
}

func (h *Hub) resolve(key pendingDispatch, result Result) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if wait := h.pending[key]; wait != nil {
		wait.finish(result)
	}
	key.Epoch = 0
	for news, waits := range h.probes {
		if waits == key {
			select {
			case news <- struct{}{}:
			default:
			}
		}
	}
}

// otherReplicas is how often a waiting probe looks for a result that another
// replica recorded, because the device is connected there.
const otherReplicas = time.Second

// await finds a call like find. While the call has no result it waits for one,
// for as long as the probe may take.
func (h *Hub) await(ctx context.Context, r Request) (record, error) {
	news := make(chan struct{}, 1)
	h.mu.Lock()
	h.probes[news] = pendingDispatch{Target: r.Target, ID: r.DispatchID}
	h.mu.Unlock()
	defer func() { h.mu.Lock(); delete(h.probes, news); h.mu.Unlock() }()
	over := time.NewTimer(time.Duration(min(r.WaitMS, callTimeout.Milliseconds())) * time.Millisecond)
	defer over.Stop()
	look := time.NewTicker(otherReplicas)
	defer look.Stop()
	for {
		rec, err := h.find(r.Target, r.DispatchID, r.OperationID, r.ToolCallID)
		if err != nil || !r.answers(rec) || rec.Outcome.Status == "completed" || len(rec.Outcome.Result) > 0 {
			return rec, err
		}
		select {
		case <-news:
		case <-look.C:
		case <-over.C:
			return rec, nil
		case <-ctx.Done():
			return rec, nil
		}
	}
}

// A reconnect is allowed to deliver the original device's receipt even when
// its current session no longer owns execution. The original registration,
// never fields chosen by the device, determines the host dispatch identity.
func (h *Hub) complete(s *session, m envelope) string {
	watch, ok := validateResult(m.Result)
	if !ok || watch || !validID(m.OperationID) || !validID(m.ToolCallID) {
		return "rejected"
	}
	// Compare the same escaped, compact wire form retained by the journal.
	normalized, err := json.Marshal(m.Result)
	if err != nil {
		return "rejected"
	}
	m.Result = normalized
	r, err := h.find(s.Target, m.RequestID, m.OperationID, m.ToolCallID)
	if errors.Is(err, errMissing) {
		return "rejected"
	}
	if err != nil {
		return "retry"
	}
	if r.Receipt == "rejected" || !r.validDelegation(m.Result, false) {
		return "rejected"
	}
	if r.Outcome.Status == "completed" {
		if !sameReceipt(m.Result, r.Outcome.Result) {
			return "rejected"
		}
		if r.Receipt == "delivered" {
			return "delivered"
		}
		if r.Direct && !r.Detached {
			if err := h.detach(r); err != nil {
				return "retry"
			}
		}
		return h.deliverNow(r)
	}
	// Keep the original evidence before external I/O. A retry of the
	// callback after an uncertain response uses the exact same dispatch ID.
	err = h.update(s.Target, r.DispatchID, func(rec *record) error {
		if rec.Outcome.Status == "completed" {
			if !sameReceipt(rec.Outcome.Result, m.Result) {
				return errConflict
			}
			m.Result = rec.Outcome.Result
			return nil
		}
		rec.Outcome = Result{Status: "completed", Result: m.Result}
		return nil
	})
	if errors.Is(err, errConflict) {
		return "rejected"
	}
	if err != nil {
		return "retry"
	}
	// The completion may precede (or replace) the synchronous reply.
	// Release any waiting call once the journal owns the evidence. The host
	// independently deduplicates the callback against a direct response.
	h.resolve(pendingDispatch{r.Target, r.SessionEpoch, r.DispatchID}, Result{Status: "completed", Result: m.Result})
	return h.deliverNow(r)
}

// post sends a late result to LobeHub.
func (h *Hub) post(r record, body json.RawMessage) string {
	payload, err := json.Marshal(struct {
		Target
		Engine      string          `json:"engine"`
		OperationID string          `json:"operationId"`
		ToolCallID  string          `json:"toolCallId"`
		ActionID    string          `json:"actionId"`
		DispatchID  string          `json:"dispatchId"`
		Result      json.RawMessage `json:"result"`
	}{r.Target, "go-v1", r.OperationID, r.ToolCallID, r.ActionID, r.DispatchID, body})
	if err != nil {
		return "rejected"
	}
	endpoint := strings.TrimRight(h.cfg.HostURL, "/") + "/api/agent/device-tool-completion"
	req, err := http.NewRequestWithContext(h.ctx, "POST", endpoint, bytes.NewReader(payload))
	if err != nil {
		return "retry"
	}
	req.Header.Set("Authorization", "Bearer "+h.cfg.ReceiptToken)
	req.Header.Set("Content-Type", "application/json")
	res, err := h.http.Do(req)
	if err != nil {
		return "retry"
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	res.Body.Close()
	state := "delivered"
	switch res.StatusCode {
	case 400, 403, 404, 409, 410, 422:
		state = "rejected"
	case 401:
		return "unauthorized"
	default:
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return "retry"
		}
	}
	return state
}

// wake has the turn of a call look at its result, which stays here. It returns
// false when no turn waits for it here: this engine does not run it, or it is over
// and LobeHub shows the result on the card of the call.
func (h *Hub) wake(r record) (bool, error) {
	signal := &agentruntimev1.SignalRequest{TurnId: r.OperationID, SignalId: "device:" + r.DispatchID, Kind: &agentruntimev1.SignalRequest_ToolInput{
		ToolInput: &agentruntimev1.ToolInput{DispatchId: r.DispatchID, AnswerJson: "{}"},
	}}
	body, err := proto.Marshal(signal)
	if err != nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(h.ctx, handshakeTimeout)
	defer cancel()
	receipt, err := h.turns.Signal(ctx, state.Signal{Turn: signal.TurnId, ID: signal.SignalId, Kind: state.Input, Subject: r.DispatchID, Body: body})
	if receipt.Status == state.Closing {
		err = errors.New("the turn is about to end")
	}
	return receipt.Status != state.Missing && receipt.Status != state.Ended, err
}

// deliver tells whoever takes the result of a call that it is here: the turn, or
// LobeHub once the turn is over and for the calls of the previous Worker.
func (h *Hub) deliver(r record, body json.RawMessage) string {
	state := "delivered"
	known, err := h.wake(r)
	if err != nil {
		return "retry"
	}
	if !known {
		if state = h.post(r, body); state != "delivered" && state != "rejected" {
			return state
		}
	}
	first := false
	err = h.update(r.Target, r.DispatchID, func(rec *record) error {
		if rec.Digest != r.Digest || rec.SessionEpoch != r.SessionEpoch {
			return errConflict
		}
		first = rec.Receipt == ""
		if first {
			rec.Receipt = state
		} else {
			state = rec.Receipt
		}
		return nil
	})
	if err != nil && !errors.Is(err, errMissing) {
		return "retry"
	}
	if first && state == "delivered" {
		h.receipts.Add(1)
	}
	return state
}
