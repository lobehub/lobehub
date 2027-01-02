package agentruntime

import (
	"errors"
	"path"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

var (
	errNullArguments = errors.New("the arguments of the call are null")
	errPath          = errors.New("a path argument is not text")
)

// audits answer whether a call must be looked at, by the name manifests use.
var audits = map[string]func(arguments any, policy *Policy) (bool, error){
	"activateToolsAudit":      auditActivation,
	"agentEmailOutboundAudit": auditEmail,
	"cloudSandboxDeleteAudit": auditDeletion,
	"dashboardDryRunAudit":    auditDryRun,
	"pathScopeAudit":          auditPaths,
}

// approvalFree are built-in tools that anyone may activate: they read, compute,
// or ask when they are called.
var approvalFree = []string{"builtin-calculator", "builtin-knowledge-base", "builtin-skill-store"}

// auditActivation lets a run ask again for tools it already has, and for those
// that need no approval.
func auditActivation(arguments any, policy *Policy) (bool, error) {
	identifiers := array(get(arguments, "identifiers"))
	enabled := map[string]bool{}
	for _, id := range policy.EnabledTools {
		enabled[id] = true
	}
	for _, item := range identifiers {
		identifier, ok := item.(string)
		tool, _, _ := strings.Cut(identifier, nameSeparator)
		if !ok || !enabled[identifier] && !enabled[tool] && !slices.Contains(approvalFree, policy.tool(identifier)) && !policy.libraries(identifier) {
			return true, nil
		}
	}
	return len(identifiers) == 0, nil
}

// libraries reports whether this is the tool for documents and it also serves
// the knowledge bases of this run.
func (p *Policy) libraries(identifier string) bool {
	return identifier == "lobe-agent-documents" && find(array(get(p.Manifests.Get(identifier), "api")), "name", "searchKnowledgeBase") != nil
}

// auditEmail lets a run answer in a thread, but not write to anyone else.
func auditEmail(arguments any, policy *Policy) (bool, error) {
	if policy.HoldEmail {
		return true, nil
	}
	if arguments == nil {
		return false, errNullArguments
	}
	return isBlank(js.AsString(get(arguments, "threadKey"))), nil
}

// auditDeletion lets a run delete what an install or a build puts back.
func auditDeletion(arguments any, _ *Policy) (bool, error) {
	return get(arguments, "regenerableOnly") != true, nil
}

// DryRun names the widget version a dry run executes.
type DryRun struct{ Widget, Version string }

// DryRunOf reads the version from the arguments of a dry run.
func DryRunOf(arguments any) (DryRun, bool) {
	widget, ok := get(arguments, "widgetId").(string)
	version, isText := get(arguments, "versionId").(string)
	return DryRun{widget, version}, ok && isText
}

// auditDryRun lets a widget run that reaches nothing outside, or only what one
// grant of its own level covers.
func auditDryRun(arguments any, policy *Policy) (bool, error) {
	run, ok := DryRunOf(arguments)
	version := policy.Widgets[run]
	if !ok || version == nil {
		return true, nil
	}
	hosts := array(get(version, "manifest", "network", "allow"))
	guarded := len(hosts) > 0
	var connectors []string
	for _, item := range array(get(version, "manifest", "env")) {
		connector := js.AsString(get(item, "connector"))
		guarded = guarded || connector != ""
		if connector = js.Trim(connector); connector != "" {
			connectors = append(connectors, connector)
		}
	}
	if !guarded {
		return false, nil
	}
	covers := func(grant any) bool {
		if coalesce(get(grant, "workspaceId"), nil) != coalesce(version.Get("workspaceId"), nil) {
			return false
		}
		for _, connector := range connectors {
			if !include(array(get(grant, "connectors")), connector) {
				return false
			}
		}
		for _, host := range hosts {
			host := js.ToLower(js.Trim(js.AsString(host)))
			if host != "" && !include(array(get(grant, "hosts")), host) {
				return false
			}
		}
		return true
	}
	for _, grant := range policy.WidgetGrants {
		if covers(grant) {
			return false, nil
		}
	}
	return true, nil
}

// auditPaths raises files outside the working directory.
func auditPaths(arguments any, policy *Policy) (bool, error) {
	if arguments == nil {
		return false, errNullArguments
	}
	directory := policy.WorkingDirectory
	if directory == "" {
		return false, nil
	}
	scope := directory
	if value := get(arguments, "scope"); js.Truthy(value) {
		own, ok := value.(string)
		if !ok {
			return false, errPath
		}
		if !within(own, directory, directory) {
			return true, nil
		}
		scope = resolvePath(own, directory)
	}
	paths, err := pathArguments(arguments)
	if err != nil {
		return false, err
	}
	for _, item := range paths {
		target, ok := item.(string)
		if !ok {
			return false, errPath
		}
		if !within(target, directory, scope) {
			return true, nil
		}
	}
	return false, nil
}

func pathArguments(arguments any) ([]any, error) {
	var paths []any
	for _, name := range []string{"path", "file_path", "directory", "oldPath", "newPath"} {
		if value := js.AsString(get(arguments, name)); value != "" {
			paths = append(paths, value)
		}
	}
	if pattern := js.AsString(get(arguments, "pattern")); strings.HasPrefix(pattern, "/") {
		paths = append(paths, pattern)
	}
	for _, item := range array(get(arguments, "items")) {
		if item == nil {
			return nil, errPath
		}
		for _, name := range []string{"oldPath", "newPath"} {
			if value := get(item, name); js.Truthy(value) {
				paths = append(paths, value)
			}
		}
	}
	return paths, nil
}

func within(target, directory, scope string) bool {
	target = resolvePath(target, scope)
	// The home directory is unknown here, so a path in it is outside.
	if isHomePath(target) {
		return false
	}
	target, directory = scopePath(target), scopePath(directory)
	return target == directory || strings.HasPrefix(target, directory+"/")
}

func isHomePath(p string) bool {
	return p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`)
}

func hasDrive(p string) bool {
	return len(p) > 1 && p[1] == ':' && (p[0] >= 'a' && p[0] <= 'z' || p[0] >= 'A' && p[0] <= 'Z')
}

func resolvePath(p, scope string) string {
	absolute := strings.HasPrefix(p, "/") || strings.HasPrefix(p, `\`) || hasDrive(p) && len(p) > 2 && (p[2] == '/' || p[2] == '\\')
	if absolute || isHomePath(p) {
		return p
	}
	return path.Clean(scope + "/" + p)
}

// scopePath is the absolute form of a path in which one contains another.
func scopePath(p string) string {
	p = strings.ReplaceAll(js.Trim(p), `\`, "/")
	if hasDrive(p) {
		p = strings.ToLower(p[:1]) + p[1:]
	} else if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return path.Clean(p)
}
