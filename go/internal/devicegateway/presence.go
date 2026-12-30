package devicegateway

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
)

// LookupMany opens one short-lived WS per authorized discovery page. The
// gateway, including the edge bridge, performs ordinary lookup per candidate.
// Empty pages never enumerate the gateway or establish a connection.
func (c Client) LookupMany(ctx context.Context, user, workspace string, ids []string) ([]Info, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	if len(ids) > 64 {
		return nil, errors.New("device page limit exceeded")
	}
	if len(ids) == 1 {
		info, err := c.Lookup(ctx, Target{UserID: user, WorkspaceID: workspace, DeviceID: ids[0]})
		if err != nil {
			return nil, err
		}
		return []Info{info}, nil
	}
	res, err := c.call(ctx, "lookup_many", Request{Target: Target{UserID: user, WorkspaceID: workspace}, CandidateIDs: ids})
	if err != nil {
		return nil, err
	}
	if len(res.Items) != len(ids) {
		return nil, errors.New("incomplete device lookup")
	}
	for i, id := range ids {
		if res.Items[i].Target != (Target{UserID: user, WorkspaceID: workspace, DeviceID: id}) {
			return nil, errors.New("device lookup target changed")
		}
	}
	return res.Items, nil
}

// LookupManyCanonical queries online presence for globally unique canonical
// device IDs without coupling lookup to a user or workspace principal.
func (c Client) LookupManyCanonical(ctx context.Context, ids []string) ([]Info, error) {
	return c.LookupMany(ctx, "", "", ids)
}

const invalidCandidates = "invalid_candidates"

func lookupMany(parent context.Context, r Request, call func(context.Context, packet) response) response {
	invalid := response{Error: invalidCandidates}
	if len(r.CandidateIDs) == 0 || len(r.CandidateIDs) > 64 || r.DeviceID != "" {
		return invalid
	}
	seen := map[string]bool{}
	for _, id := range r.CandidateIDs {
		if !(Target{UserID: r.UserID, WorkspaceID: r.WorkspaceID, DeviceID: id}).valid() || seen[id] {
			return invalid
		}
		seen[id] = true
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	items := make([]Info, len(r.CandidateIDs))
	slots := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for i, id := range r.CandidateIDs {
		if ctx.Err() != nil {
			break
		}
		slots <- struct{}{}
		wg.Go(func() {
			defer func() { <-slots }()
			t := Target{UserID: r.UserID, WorkspaceID: r.WorkspaceID, DeviceID: id}
			detail := call(ctx, packet{Type: "lookup", Request: Request{Target: t}})
			if detail.Error != "" || detail.Info.Target != t {
				cancel()
				return
			}
			info := detail.Info
			info.Platform = PublicPlatform(info.Platform)
			info.Channel = ptyChannel(info.Channel)
			info.Capabilities = PublicCapabilities(info.Capabilities, info.Channel)
			info.CapabilitiesHash = ""
			items[i] = info
		})
	}
	wg.Wait()
	if ctx.Err() != nil {
		return response{Error: "device_lookup_failed"}
	}
	return response{Items: items}
}

func PublicPlatform(platform string) string {
	switch platform {
	case "darwin", "linux", "win32", "android", "ios", "windows", "macos":
		return platform
	}
	return ""
}

func ptyChannel(channel string) string {
	switch channel {
	case "cli", "cli-dev", "desktop", "desktop-dev":
		return channel
	}
	return ""
}

// The device and edge protocol uses exact JS keys. Decoding a JSON struct
// would also accept case-folded keys that older clients don't implement.
func capabilityFields(raw json.RawMessage) map[string]json.RawMessage {
	var fields map[string]json.RawMessage
	if len(raw) > 32<<10 || json.Unmarshal(raw, &fields) != nil {
		return nil
	}
	return fields
}

func SupportsMCP(raw json.RawMessage) bool {
	return string(capabilityFields(raw)["mcpV1"]) == "true"
}

// A script dispatch is private to a capable device. Its command and
// optional archive grants must come from the host's single-use claim.
func ValidSkillArguments(api string, args, capabilities json.RawMessage) bool {
	fields := capabilityFields(capabilities)
	if api != "runCommand" || string(fields["directoryV1"]) != "true" || string(fields["skillV1"]) != "true" || !ValidLocalArguments(api, args, capabilities) {
		return false
	}
	var v struct {
		Command  string            `json:"command"`
		Archives []json.RawMessage `json:"__skill"`
	}
	return json.Unmarshal(args, &v) == nil && v.Command != "" && v.Archives != nil && len(v.Archives) <= 32
}

// Bounded reports whether the arguments of a local tool name the directory it
// may touch. Without one the device decides, as it does for calls that come
// through the previous gateway. Whoever needs a boundary has to send it.
func Bounded(args json.RawMessage) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(args, &fields) != nil {
		return false
	}
	for name := range fields {
		if strings.EqualFold(name, directoryKey) {
			return true
		}
	}
	return false
}

const directoryKey = "__directory"

// ValidLocalArguments is checked on the claimed arguments and at handoff
// to the current session. Only the endpoint can validate physical paths.
func ValidLocalArguments(api string, args, capabilities json.RawMessage) bool {
	var fields map[string]json.RawMessage
	if len(args) > 256<<10 || json.Unmarshal(args, &fields) != nil || fields == nil {
		return false
	}
	const key = directoryKey
	for k := range fields {
		if k != key && strings.EqualFold(k, key) {
			return false
		}
	}
	grant, scoped := fields[key]
	if !scoped {
		return !fileMutation(api)
	}
	var bounds map[string]string
	if string(capabilityFields(capabilities)["directoryV1"]) != "true" || json.Unmarshal(grant, &bounds) != nil {
		return false
	}
	if fileMutation(api) {
		return len(bounds) == 3 && fileVersionCapable(capabilities) && versionDigest(bounds["resourceVersion"]) && filePathsAllowed(api, fields, bounds)
	}
	if len(bounds) != 2 {
		return false
	}
	for _, k := range []string{"root", "path"} {
		if bounds[k] == "" || strings.ContainsRune(bounds[k], 0) {
			return false
		}
	}
	return true
}

func PublicCapabilities(raw json.RawMessage, channel ...string) json.RawMessage {
	var caps struct {
		Directory   bool   `json:"directoryV1,omitempty"`
		FileVersion bool   `json:"fileVersionV1,omitempty"`
		Skill       bool   `json:"skillV1,omitempty"`
		MCP         bool   `json:"mcpV1,omitempty"`
		PTY         string `json:"ptyV1,omitempty"`
		Streaming   *struct {
			Desktop   bool `json:"desktop"`
			Simulator bool `json:"simulator"`
		} `json:"streaming,omitempty"`
	}
	fields := capabilityFields(raw)
	caps.Directory = string(fields["directoryV1"]) == "true"
	caps.FileVersion = caps.Directory && string(fields["fileVersionV1"]) == "true"
	caps.Skill = caps.Directory && string(fields["skillV1"]) == "true"
	caps.MCP = string(fields["mcpV1"]) == "true"
	if raw := fields["streaming"]; raw != nil && json.Unmarshal(raw, &caps.Streaming) != nil {
		caps.Streaming = nil
	}
	// The gateway connection chooses the PTY host. Ignore any attempt to
	// self-advertise this server capability in an arbitrary device payload.
	if len(channel) == 1 {
		caps.PTY = ptyChannel(channel[0])
	}
	out, _ := json.Marshal(caps)
	return out
}
