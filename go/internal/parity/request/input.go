// Package request replays recorded model calls through pkg/modelruntime and
// sends the results to a capture service instead of the upstream.
package request

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Input is one line of the input file.
type Input struct {
	Commit string
	Op     string
	Seq    int64
	Step   int64
	Call   int64
	Kind   string
	// Name identifies a synthetic call in tests.
	Name string

	Request modelruntime.Call

	route json.RawMessage
}

// ID names the call in the capture URL and in the results.
func (in *Input) ID() string { return fmt.Sprintf("%s.%d.%d", in.Op, in.Seq, in.Call) }

// fakeKey stands in for every upstream credential.
const fakeKey = "offline"

var (
	validOp    = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	credential = regexp.MustCompile(`(?i)^(api[-_]?key|x-api-key|x-goog-api-key|authorization|proxy-authorization|cookie|password|private_?key|(client_?|access_?key_?)secret|access_?key(_?id)?|secret_?(access_?)?key|session_?token|access_?token|credentials|googleAuthOptions)$`)
)

// findCredential reports the path of a field that names a credential. Inputs
// are shared files, so they must never hold one.
func findCredential(value any, path string) string {
	items, _ := js.AsArray(value)
	for i, item := range items {
		if found := findCredential(item, fmt.Sprintf("%s[%d]", path, i)); found != "" {
			return found
		}
	}
	for key, child := range js.AsObject(value).All() {
		at := path + "." + key
		if credential.MatchString(key) && js.Truthy(child) {
			return at
		}
		if found := findCredential(child, at); found != "" {
			return found
		}
	}
	return ""
}

// IsCredential tells whether a field of this name holds a credential.
func IsCredential(name string) bool { return credential.MatchString(name) }

// ValidOp tells whether an operation can be named in files and addresses.
func ValidOp(op string) bool { return validOp.MatchString(op) }

// ParseInput decodes one line. Blobs are read from the given directory.
func ParseInput(line, blobs string) (*Input, error) {
	value, err := js.Parse(strings.ToValidUTF8(line, "\uFFFD"))
	if err != nil {
		return nil, err
	}
	root := js.AsObject(value)
	if root.Get("v") != 1.0 {
		return nil, fmt.Errorf("unsupported input version %v", root.Get("v"))
	}
	integer := func(key string) int64 { n, _ := root.Get(key).(float64); return int64(n) }
	in := &Input{
		Commit: js.AsString(root.Get("commit")), Op: js.AsString(root.Get("op")), Kind: js.AsString(root.Get("kind")),
		Name: js.AsString(root.Get("name")), Seq: integer("seq"), Step: integer("step"), Call: integer("call"),
	}
	if !ValidOp(in.Op) {
		return nil, errors.New("op is missing or cannot be part of a URL")
	}
	if missing, _ := js.AsArray(root.Get("missing")); len(missing) > 0 {
		// Whoever made the input already knows that it is not complete.
		lacks := &modelruntime.MissingError{}
		for _, item := range missing {
			lacks.Inputs = append(lacks.Inputs, js.ToString(item))
		}
		return in, lacks
	}
	payload, route := js.AsObject(root.Get("payload")), js.AsObject(root.Get("route"))
	if payload == nil || route == nil {
		return in, errors.New("payload and route are required")
	}
	in.route = recordedRoute(route)
	if found := findCredential(route, "route"); found != "" {
		return in, fmt.Errorf("%s holds a credential; remove it from the input", found)
	}
	rewrites, err := parseRewrites(route.Get("rewrites"))
	if err != nil {
		return in, err
	}
	options := js.AsObject(root.Get("options"))
	env := map[string]*string{}
	for name, value := range js.AsObject(root.Get("env")).All() {
		env[name] = nil
		if text, ok := value.(string); ok {
			env[name] = &text
		}
	}
	routeOptions := js.AsObject(route.Get("options"))
	if routeOptions == nil {
		routeOptions = js.Obj()
	}
	in.Request = modelruntime.Call{
		Payload: payload,
		Options: modelruntime.Options{
			User:                  js.AsString(options.Get("user")),
			TopicID:               js.AsString(js.AsObject(options.Get("metadata")).Get("topicId")),
			TaskID:                js.AsString(js.AsObject(options.Get("metadata")).Get("taskId")),
			SessionID:             js.AsString(options.Get("sessionId")),
			ToolActivationContext: js.AsObject(options.Get("toolActivationContext")),
		},
		Route: modelruntime.Route{
			Provider: js.AsString(route.Get("provider")), APIType: js.AsString(route.Get("apiType")),
			RouterID: js.AsString(route.Get("routerId")), ChannelID: js.AsString(route.Get("channelId")),
			Options: routeOptions, APIKey: fakeKey, AccountToken: "account", Rewrites: rewrites,
		},
		Env: func(name string) (*string, bool) {
			value, known := env[name]
			return value, known
		},
		ModelsDev: js.AsObject(root.Get("modelsDev")),
		Assets:    &assets{files: js.AsObject(root.Get("assets")), blobs: blobs},
		Version:   js.AsString(root.Get("version")),
	}
	if in.Request.Route.APIType == "huggingface" && !js.Truthy(route.Get("foreignKey")) {
		in.Request.Route.APIKey = "hf_" + fakeKey
	}
	if js.Truthy(route.Get("noKey")) {
		in.Request.Route.APIKey, in.Request.Route.AccountToken = "", ""
	}
	return in, nil
}

func parseRewrites(value any) (modelruntime.Rewrites, error) {
	var out modelruntime.Rewrites
	record := js.AsObject(value)
	if record.Has("metadataUserId") {
		id := js.AsString(record.Get("metadataUserId"))
		out.MetadataUserID = &id
	}
	defaults, _ := js.AsArray(record.Get("bodyDefaults"))
	for _, item := range defaults {
		d := js.AsObject(item)
		next := modelruntime.BodyDefault{
			Path: js.AsString(d.Get("path")), Key: js.AsString(d.Get("key")), Value: js.AsObject(d.Get("value")),
		}
		if next.Path == "" || next.Key == "" || next.Value == nil {
			return out, errors.New("route.rewrites.bodyDefaults entries need path, key and value")
		}
		out.BodyDefaults = append(out.BodyDefaults, next)
	}
	return out, nil
}

// assets reads media from content-addressed files.
type assets struct {
	files *js.Object
	blobs string
}

var blobName = regexp.MustCompile(`^[0-9a-f]{64}$`)

// ReadBlob returns the file with this SHA-256, or nil.
func ReadBlob(dir, name string) []byte {
	if !blobName.MatchString(name) {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return nil
	}
	if digest := sha256.Sum256(data); hex.EncodeToString(digest[:]) != name {
		return nil
	}
	return data
}

func (a *assets) media(value any) *modelruntime.Media {
	record := js.AsObject(value)
	data := ReadBlob(a.blobs, js.AsString(record.Get("blob")))
	if data == nil {
		return nil
	}
	return &modelruntime.Media{MIME: js.AsString(record.Get("mimeType")), Data: data}
}

func (a *assets) load(key string) (modelruntime.Asset, bool) {
	record := js.AsObject(a.files.Get(key))
	if record == nil {
		return modelruntime.Asset{}, false
	}
	if js.Truthy(record.Get("gone")) {
		return modelruntime.Asset{Err: errors.New("the file is gone")}, true
	}
	asset := modelruntime.Asset{Source: a.media(record.Get("source")), Sent: a.media(record.Get("sent"))}
	if status, ok := record.Get("status").(float64); ok {
		asset = modelruntime.Asset{Err: fmt.Errorf("Failed to download file: HTTP %v", status)}
	}
	if said := js.AsString(record.Get("error")); said != "" {
		asset = modelruntime.Asset{Err: errors.New(said)}
	}
	if js.Truthy(record.Get("large")) {
		asset = modelruntime.Asset{Err: modelruntime.ErrTooLarge}
	}
	if record.Has("head") {
		head := js.AsObject(record.Get("head"))
		length, stated := head.Get("bytes").(float64)
		if !stated {
			length = -1
		}
		asset.Head = &modelruntime.Head{OK: head != nil, Length: int64(length), MIME: js.AsString(head.Get("mimeType"))}
	}
	return asset, true
}

func (a *assets) Asset(url string, _ modelruntime.Need) (modelruntime.Asset, bool) {
	return a.load(url)
}

// Inline looks a data URI up as "sha256:<hex of the decoded bytes>".
func (a *assets) Inline(_ string, data []byte) (modelruntime.Asset, bool) {
	digest := sha256.Sum256(data)
	return a.load("sha256:" + strings.ToLower(hex.EncodeToString(digest[:])))
}
