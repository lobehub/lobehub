package agentruntime

import (
	"errors"
	"slices"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func stringsOf(value any) []string {
	items, ok := js.AsArray(value)
	if !ok {
		return nil
	}
	out := []string{}
	for _, item := range items {
		out = append(out, js.AsString(item))
	}
	return out
}

func policyOf(in *js.Object) *Policy {
	policy := &Policy{
		Intervention:     js.AsObject(in.Get("userConfig")),
		Blacklist:        array(in.Get("securityBlacklist")),
		EnabledTools:     stringsOf(in.Get("enabledToolIds")),
		WorkingDirectory: js.AsString(in.Get("workingDirectory")),
		HoldEmail:        in.Get("holdEmail") == true,
		Widgets:          map[DryRun]*js.Object{},
		WidgetGrants:     array(in.Get("grants")),
		Renamed:          js.AsObject(in.Get("renamedTools")),
		Manifests:        js.AsObject(in.Get("manifests")),
	}
	if widget := js.AsObject(in.Get("widget")); widget != nil {
		policy.Widgets[DryRun{"w1", "v1"}] = widget
	}
	return policy
}

func TestApproval(t *testing.T) {
	compare(t, "approval", map[string]answer{
		"blacklist": func(*js.Object) (any, error) { return DefaultBlacklist(), nil },
		"regexp": func(in *js.Object) (any, error) {
			re, err := compileRegexp(js.AsString(in.Get("pattern")))
			if err != nil {
				return nil, err
			}
			return re.test(js.AsString(in.Get("value"))), nil
		},
		"match": func(in *js.Object) (any, error) {
			return matches(js.AsObject(in.Get("match")), in.Get("arguments"))
		},
		"scopePath": func(in *js.Object) (any, error) { return scopePath(js.AsString(in.Get("path"))), nil },
		"approval": func(in *js.Object) (any, error) {
			approval, err := CheckApproval(js.AsObject(in.Get("call")), js.AsObject(in.Get("manifests")), policyOf(in))
			return []string{"run", "ask", "reject"}[approval.Verdict], err
		},
	})
}

func TestUnknownAuditAsks(t *testing.T) {
	call := js.Obj("identifier", "shell", "apiName", "run", "arguments", "{}")
	manifests := js.Obj("shell", js.Obj("humanIntervention", js.Obj("dynamic", js.Obj("type", "newAudit", "default", "never"))))
	for mode, want := range map[string]Verdict{"manual": Ask, "allow-list": Ask, "auto-run": Ask, "headless": Reject} {
		got, err := CheckApproval(call, manifests, &Policy{Intervention: js.Obj("approvalMode", mode)})
		if err != nil || got != (Approval{want, "newAudit"}) {
			t.Errorf("%s: %+v, %v", mode, got, err)
		}
	}
	steps, unknown, err := AfterReply(&Turn{Calls: []any{call}, Manifests: manifests, Policy: &Policy{}})
	if err != nil || len(steps) != 1 || steps[0].Kind != StepAsk || !slices.Equal(unknown, []string{"newAudit"}) {
		t.Errorf("%+v, %v, %v", steps, unknown, err)
	}
}

func TestDryRunNamesAWidgetAndItsVersion(t *testing.T) {
	for _, arguments := range []*js.Object{js.Obj("widgetId", "w"), js.Obj("versionId", "v"), nil} {
		if _, ok := DryRunOf(arguments); ok {
			t.Errorf("%v names a version", arguments)
		}
	}
	if run, ok := DryRunOf(js.Obj("widgetId", "w", "versionId", "v")); !ok || run != (DryRun{"w", "v"}) {
		t.Errorf("%v, %v", run, ok)
	}
}

func TestRegexpRefusesWhatItCannotMatch(t *testing.T) {
	for _, pattern := range []string{`(a)\1`, `(((((((((a)))))))))\9`, `[a](b)\1`, `(?<n>a)\1`, `(?<n>a)(b)\2`, `(?<!a)(?<=b)(c)\1`, `(?i:a)`, `(?<n>a)\k<n>`, `(((a{99}){99}){99}){99}`, `(){2147483647}`, `a{99999999999}`, `((?=a{9999})){9999}`} {
		if _, err := compileRegexp(pattern); !errors.Is(err, errRegexpUnsupported) {
			t.Errorf("%s: %v", pattern, err)
		}
	}
}

func TestAnApprovalRememberedBeforeARename(t *testing.T) {
	renamed := js.Obj("lobe-webhook", "builtin-webhook")
	manifests := js.Obj(
		"builtin-webhook", js.Obj("humanIntervention", "required"),
		"lobe-webhook", js.Obj("humanIntervention", "required"),
	)
	for _, tt := range []struct {
		called, remembered string
		renamed            *js.Object
		want               Verdict
	}{
		{"builtin-webhook", "lobe-webhook/create", renamed, Run},
		{"lobe-webhook", "builtin-webhook/create", renamed, Run},
		{"lobe-webhook", "lobe-webhook/create", renamed, Run},
		{"builtin-webhook", "lobe-webhook/remove", renamed, Ask},
		{"builtin-webhook", "lobe-webhook", renamed, Ask},
		{"builtin-webhook", "lobe-webhook/create", nil, Ask},
	} {
		call := js.Obj("identifier", tt.called, "apiName", "create", "arguments", "{}")
		got, err := CheckApproval(call, manifests, &Policy{
			Intervention: js.Obj("approvalMode", "manual", "allowList", []any{tt.remembered}),
			Renamed:      tt.renamed,
		})
		if err != nil || got.Verdict != tt.want {
			t.Errorf("%+v: %+v, %v", tt, got, err)
		}
	}
}
