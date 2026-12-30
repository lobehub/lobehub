package devicegateway

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

const (
	// OnlinePath is where LobeHub Server asks which devices are online.
	OnlinePath = "/internal/v1/devices/presence"
	// LobeHub Server waits 3.5 seconds, then goes on as if no device was online.
	presenceTimeout = 3 * time.Second
)

// Presence is one connected device as LobeHub Server gets to see it.
type Presence struct {
	DeviceID     string          `json:"deviceId"`
	Authority    string          `json:"authority"`
	RouteVersion uint64          `json:"routeVersion"`
	SessionEpoch uint64          `json:"sessionEpoch"`
	Platform     string          `json:"platform"`
	Capabilities json.RawMessage `json:"capabilities"`
}

// presence says which of the given devices are connected. LobeHub Server has
// checked who may see them. Only connections of the given user and workspace
// count, and being listed does not permit a call.
//
// The credential is the one that the two services share already. Unlike the one
// of Workers it cannot reach a device.
func (h *Hub) presence(w http.ResponseWriter, r *http.Request) {
	var query struct {
		Mode        string   `json:"mode"`
		UserID      string   `json:"userId"`
		WorkspaceID string   `json:"workspaceId"`
		DeviceIDs   []string `json:"deviceIds"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&query) != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	switch query.Mode {
	case "":
		if !validID(query.UserID) || query.WorkspaceID != "" && !validID(query.WorkspaceID) {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
	case "canonical":
		if query.UserID != "" || query.WorkspaceID != "" {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
	default:
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	online := []Presence{}
	if len(query.DeviceIDs) > 0 {
		ctx, cancel := context.WithTimeout(r.Context(), presenceTimeout)
		defer cancel()
		// A lookup without Redis says that the device is offline.
		if h.db.Ping(ctx).Err() != nil {
			http.Error(w, "device registry unavailable", http.StatusServiceUnavailable)
			return
		}
		found := lookupMany(ctx, Request{Target: Target{UserID: query.UserID, WorkspaceID: query.WorkspaceID}, CandidateIDs: query.DeviceIDs}, h.handle)
		switch found.Error {
		case "":
		case invalidCandidates:
			http.Error(w, "invalid devices", http.StatusBadRequest)
			return
		default:
			http.Error(w, "device lookup failed", http.StatusServiceUnavailable)
			return
		}
		for _, info := range found.Items {
			if info.Online {
				online = append(online, Presence{info.DeviceID, info.Authority, info.RouteVersion, info.SessionEpoch, info.Platform, info.Capabilities})
			}
		}
	}
	answer(w, http.StatusOK, map[string]any{"devices": online})
}
