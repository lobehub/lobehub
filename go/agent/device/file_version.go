package device

import (
	"encoding/hex"
	"encoding/json"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	fileVersionPath     = "/loop/v1/file-version"
	fileVersionAudience = issuer + ":file-version"
	fileVersionMethod   = "getFileVersion"
)

func versionDigest(s string) bool {
	if len(s) != 64 || s != strings.ToLower(s) {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

func fileMutation(api string) bool {
	return api == "writeFile" || api == "editFile" || api == "moveFiles"
}

func fileVersionCapable(raw json.RawMessage) bool {
	flags := capabilityFields(raw)
	return string(flags["loopDirectoryV1"]) == "true" && string(flags["loopFileVersionV1"]) == "true"
}

// These are already absolute, host-normalized paths. Validate their lexical
// scope independently of the gateway OS. The device checks physical paths.
func filePathKey(s string) (string, bool) {
	if s == "" || len(s) > 4096 || !utf8.ValidString(s) || strings.IndexFunc(s, unicode.IsControl) >= 0 {
		return "", false
	}
	var tail string
	switch {
	case strings.HasPrefix(s, "/") && !strings.Contains(s, `\`):
		tail = s[1:]
	case len(s) >= 3 && (s[0] >= 'A' && s[0] <= 'Z' || s[0] >= 'a' && s[0] <= 'z') && s[1:3] == `:\`:
		if strings.ContainsAny(s[2:], "/:") {
			return "", false
		}
		s = strings.ToLower(strings.ReplaceAll(s, `\`, "/"))
		tail = s[3:]
	case strings.HasPrefix(s, `\\`) && !strings.ContainsAny(s, "/:"):
		s = strings.ToLower(strings.ReplaceAll(s, `\`, "/"))
		tail = strings.TrimSuffix(s[2:], "/")
		if !strings.Contains(tail, "/") || strings.HasPrefix(tail, "?/") {
			return "", false
		}
	default:
		return "", false
	}
	if tail != "" {
		for part := range strings.SplitSeq(tail, "/") {
			if part == "" || part == "." || part == ".." {
				return "", false
			}
		}
	}
	return strings.TrimSuffix(s, "/"), true
}

func filePathsAllowed(api string, args map[string]json.RawMessage, bounds map[string]string) bool {
	root, rootOK := filePathKey(bounds["root"])
	scope, scopeOK := filePathKey(bounds["path"])
	if !rootOK || !scopeOK || strings.HasPrefix(scope, "//") != strings.HasPrefix(root, "//") || scope != root && !strings.HasPrefix(scope, root+"/") {
		return false
	}
	valid := func(value json.RawMessage) bool {
		var target string
		if json.Unmarshal(value, &target) != nil {
			return false
		}
		key, ok := filePathKey(target)
		return ok && strings.HasPrefix(key, scope+"/") && (strings.HasPrefix(scope, "//") == strings.HasPrefix(key, "//"))
	}
	switch api {
	case "writeFile":
		return valid(args["path"])
	case "editFile":
		return valid(args["file_path"])
	case "moveFiles":
		var items []json.RawMessage
		if json.Unmarshal(args["items"], &items) != nil || len(items) == 0 || len(items) > 32 {
			return false
		}
		for _, item := range items {
			pair, ok := object(item, "oldPath", "newPath")
			if !ok || !valid(pair["oldPath"]) || !valid(pair["newPath"]) {
				return false
			}
		}
		return true
	}
	return false
}

// The signed preview never transports file contents, edits or arbitrary
// RPC arguments. The actual write uses a separate claimed action.
func parseFileVersion(raw []byte) (ptyCall, bool) {
	var q ptyCall
	fields, ok := object(raw, "api", "args", "__loopDirectory")
	var api string
	if !ok || json.Unmarshal(fields["api"], &api) != nil || !fileMutation(api) {
		return q, false
	}
	dir, ok := object(fields["__loopDirectory"], "root", "path")
	var bounds map[string]string
	if !ok || len(dir) != 2 || json.Unmarshal(fields["__loopDirectory"], &bounds) != nil {
		return q, false
	}
	args, ok := object(fields["args"], "path", "file_path", "items")
	if !ok || len(args) != 1 || !filePathsAllowed(api, args, bounds) {
		return q, false
	}
	q.method = fileVersionMethod
	if json.Unmarshal(raw, &q.params) != nil {
		return q, false
	}
	return q, true
}

func checkedVersion(raw json.RawMessage) string {
	body, ok := object(raw, "success", "data")
	if !ok || string(body["success"]) != "true" {
		return ""
	}
	data, ok := object(body["data"], "resourceVersion")
	var version string
	if !ok || json.Unmarshal(data["resourceVersion"], &version) != nil || !versionDigest(version) {
		return ""
	}
	return version
}
