package agentruntime

import (
	_ "embed"
	"errors"
	"slices"
	"strings"
	"sync"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// What the model reads, and the reason stored, for a call that needs an
// approval nobody can give.
const (
	UnavailableText   = "This run cannot wait for user interaction. Continue in a user-facing conversation to answer questions or approve tools."
	UnavailableReason = "human_intervention_unavailable"
)

// Verdict is what happens to a tool call.
type Verdict int

const (
	Run Verdict = iota
	Ask
	Reject
)

// Policy is what a run settled about approvals before its first call.
type Policy struct {
	// Intervention is the user's setting: approvalMode, allowList, unattended.
	// Nil is manual.
	Intervention *js.Object
	// Blacklist replaces the default security rules when it is not nil.
	Blacklist        []any
	EnabledTools     []string
	WorkingDirectory string
	// HoldEmail makes every outgoing mail wait: mail from outside started the
	// run or is part of its topic.
	HoldEmail bool
	// Widgets holds the versions that dry runs name, with `manifest` and
	// `workspaceId`. A missing one needs approval.
	Widgets map[DryRun]*js.Object
	// WidgetGrants is the user's `widgetDryRunGrants`.
	WidgetGrants []any
	// Renamed maps the former identifiers of tools to the present ones. An
	// approval remembered under either name counts.
	Renamed *js.Object
	// Manifests are the tools the run has or may activate, by identifier.
	Manifests *js.Object
}

// Approval is the decision on one call.
type Approval struct {
	Verdict Verdict
	// UnknownAudit names an audit the manifest asks for and this engine lacks.
	// Such a call always needs approval.
	UnknownAudit string
}

//go:embed blacklist.json
var blacklistJSON string

// DefaultBlacklist is the security rules of a run that brings none.
var DefaultBlacklist = sync.OnceValue(func() []any {
	rules, err := js.Parse(blacklistJSON)
	if err != nil {
		panic(err)
	}
	return array(rules)
})

// CheckApproval decides whether a call may run now. A bad regular expression in
// a rule, or arguments no rule can read, is an error. A good one that this
// engine cannot run leaves the decision to the user.
func CheckApproval(call, manifests *js.Object, policy *Policy) (Approval, error) {
	manifest := js.AsObject(manifests.Get(js.String(call.Get("identifier"))))
	api := find(array(manifest.Get("api")), "name", call.Get("apiName"))
	config := coalesce(api.Get("humanIntervention"), manifest.Get("humanIntervention"))
	arguments := js.Obj()
	source := js.AsString(call.Get("arguments"))
	var parsed any = arguments
	if source != "" {
		if value, err := js.Parse(source); err == nil {
			parsed = value
		}
	}
	mode := coalesce(policy.Intervention.Get("approvalMode"), js.Undefined)
	if policy.Intervention == nil {
		mode = "manual"
	}

	needed, unknown, err := needsApproval(call, parsed, config, manifest != nil, mode, policy)
	if errors.Is(err, errRegexpUnsupported) {
		needed, err = true, nil
	}
	switch {
	case err != nil:
		return Approval{}, err
	case !needed:
		return Approval{Verdict: Run}, nil
	case mode == "headless" || js.Truthy(policy.Intervention.Get("unattended")):
		return Approval{Reject, unknown}, nil
	}
	return Approval{Ask, unknown}, nil
}

func needsApproval(call *js.Object, arguments, config any, known bool, mode any, policy *Policy) (needed bool, unknown string, err error) {
	blacklist := policy.Blacklist
	if blacklist == nil {
		blacklist = DefaultBlacklist()
	}
	always, err := blacklisted(blacklist, "always", arguments)
	if err != nil {
		return false, "", err
	}
	required, err := blacklisted(blacklist, "required", arguments)
	if err != nil || always {
		return always, "", err
	}

	dynamic := js.AsObject(get(config, "dynamic"))
	var decided any
	if dynamic != nil {
		name := js.String(dynamic.Get("type"))
		audit, ok := audits[name]
		if !ok {
			return true, name, nil
		}
		raised, err := audit(arguments, policy)
		if err != nil {
			return false, "", err
		}
		decided = coalesce(dynamic.Get("default"), "never")
		if raised {
			decided = coalesce(dynamic.Get("policy"), "always")
		}
	} else if decided, err = configured(config, arguments); err != nil {
		return false, "", err
	}

	switch {
	case decided == "always":
		return true, "", nil
	case required:
		return mode != "auto-run", "", nil
	case mode == "headless" || mode == "auto-run":
		return false, "", nil
	case dynamic != nil && decided == "never":
		return false, "", nil
	case !known:
		return true, "", nil
	case policy.remembered(call):
		return false, "", nil
	}
	return mode == "allow-list" || decided != "never", "", nil
}

// remembered reports whether the user's allow list names the API of a call.
func (p *Policy) remembered(call *js.Object) bool {
	key := p.present(text(call.Get("identifier"), "/", call.Get("apiName")))
	return slices.ContainsFunc(array(p.Intervention.Get("allowList")), func(item any) bool {
		name, ok := item.(string)
		return ok && p.present(name) == key
	})
}

// present is an `identifier/apiName` key under the tool's present identifier.
func (p *Policy) present(key string) string {
	if identifier, api, found := strings.Cut(key, "/"); found {
		return p.tool(identifier) + "/" + api
	}
	return key
}

func (p *Policy) tool(identifier string) string { return CurrentTool(p.Renamed, identifier) }

// CurrentTool is the present identifier of a tool that may have had another.
func CurrentTool(renamed *js.Object, identifier string) string {
	if name, ok := renamed.Get(identifier).(string); ok {
		return name
	}
	return identifier
}

func blacklisted(blacklist []any, policy string, arguments any) (bool, error) {
	for _, rule := range blacklist {
		if coalesce(get(rule, "policy"), "always") != policy {
			continue
		}
		match := js.AsObject(get(rule, "match"))
		if match == nil {
			continue
		}
		if ok, err := matches(match, arguments); ok || err != nil {
			return ok, err
		}
	}
	return false, nil
}

// configured is the policy a manifest gives a call: a fixed one, or that of the
// first rule that matches.
func configured(config, arguments any) (any, error) {
	if policy, ok := config.(string); ok && policy != "" {
		return policy, nil
	}
	rules, ok := js.AsArray(config)
	if !ok {
		return "never", nil
	}
	for _, rule := range rules {
		match := js.AsObject(get(rule, "match"))
		if match == nil {
			return get(rule, "policy"), nil
		}
		if ok, err := matches(match, arguments); err != nil {
			return nil, err
		} else if ok {
			return get(rule, "policy"), nil
		}
	}
	return "required", nil
}

// matches reports whether every matcher accepts its argument.
func matches(match *js.Object, arguments any) (bool, error) {
	for name, matcher := range match.All() {
		if arguments == nil {
			return false, errNullArguments
		}
		value := get(arguments, name)
		if js.IsUndefined(value) {
			return false, nil
		}
		if ok, err := accepts(matcher, js.String(value)); !ok || err != nil {
			return false, err
		}
	}
	return true, nil
}

func accepts(matcher any, value string) (bool, error) {
	if pattern, ok := matcher.(string); ok {
		return wildcard(pattern, value)
	}
	pattern := js.String(get(matcher, "pattern"))
	switch get(matcher, "type") {
	case "exact":
		return value == pattern, nil
	case "prefix":
		return strings.HasPrefix(value, pattern), nil
	case "wildcard":
		return wildcard(pattern, value)
	case "regex":
		re, err := compileRegexp(pattern)
		return err == nil && re.test(value), err
	}
	return false, nil
}

// wildcard matches `*` within one line. `git add:*` also accepts `git add`.
func wildcard(pattern, value string) (bool, error) {
	if parts := strings.Split(pattern, ":"); len(parts) > 1 && parts[1] == "*" {
		return strings.HasPrefix(value, parts[0]+":") || value == parts[0], nil
	}
	var escaped strings.Builder
	for i := range len(pattern) {
		switch c := pattern[i]; {
		case c == '*':
			escaped.WriteString(".*")
		case strings.IndexByte(`$()+.?[\]^{|}`, c) >= 0:
			escaped.WriteString(`\` + string(c))
		default:
			escaped.WriteByte(c)
		}
	}
	re, err := compileRegexp("^" + escaped.String() + "$")
	return err == nil && re.test(value), err
}
