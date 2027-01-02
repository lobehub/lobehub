package modelruntime

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of packages/model-runtime/src/providers/anthropic/modelId.ts.

type claudeModel struct {
	family       string
	major        int
	minor        int // -1 when the id has none
	dotSeparator bool
	source       string
}

var (
	claudeFamilyFirst  = regexp.MustCompile(`^claude-([a-z][a-z0-9]*)-(\d+)(?:([-.])(\d+))?(?:\b|[-.:])`)
	claudeVersionFirst = regexp.MustCompile(`^claude-(\d+)(?:([-.])(\d+))?-([a-z][a-z0-9]*)(?:\b|[-.:])`)
)

func parseClaudeModel(model string) *claudeModel {
	id := strings.ToLower(js.Trim(model))
	source := ""
	switch i := strings.LastIndex(id, "anthropic."); {
	case strings.HasPrefix(id, "anthropic/"):
		id, source = id[len("anthropic/"):], "openRouter"
	case i >= 0:
		id, source = id[i+len("anthropic."):], "bedrock"
	case strings.HasPrefix(id, "claude-"):
		source = "anthropic"
	default:
		return nil
	}
	parsed := &claudeModel{minor: -1, source: source}
	var major, separator, minor string
	if m := claudeFamilyFirst.FindStringSubmatch(id); m != nil {
		parsed.family, major, separator, minor = m[1], m[2], m[3], m[4]
	} else if m := claudeVersionFirst.FindStringSubmatch(id); m != nil {
		major, separator, minor, parsed.family = m[1], m[2], m[3], m[4]
	} else {
		return nil
	}
	parsed.major, _ = strconv.Atoi(major)
	if len(minor) == 1 || len(minor) == 2 {
		parsed.minor, _ = strconv.Atoi(minor)
		parsed.dotSeparator = separator == "."
	}
	return parsed
}

// withoutClaudePrefix is the id from "claude-" on, for relays that put their own
// prefix first. Everything about replayed thinking goes through it.
func withoutClaudePrefix(model string) string {
	return model[max(0, strings.Index(js.ToLower(model), "claude-")):]
}

// IsPrefixCheckedClaude reports a model that checks whether replayed thinking
// still fits the conversation before it.
func IsPrefixCheckedClaude(model string) bool {
	m := parseClaudeModel(withoutClaudePrefix(model))
	if m == nil {
		return false
	}
	since := 5
	if m.in("fable", "mythos") {
		since = 1
	}
	return m.major > 5 || m.major == 5 && max(m.minor, 0) >= since
}

func (m *claudeModel) in(families ...string) bool { return slices.Contains(families, m.family) }

func supportsClaudeCache(id string) bool {
	m := parseClaudeModel(id)
	return strings.HasPrefix(id, "claude-") && m != nil &&
		(m.is37OrLater() || m.major == 3 && m.minor == 5 && m.in("haiku", "sonnet"))
}

func isThinkingWithToolClaude(model string) bool {
	return parseClaudeModel(model).is37OrLater()
}

func (m *claudeModel) is37OrLater() bool {
	switch {
	case m == nil:
		return false
	case m.major >= 5:
		return true
	case m.major == 4:
		return m.in("opus", "sonnet") || m.family == "haiku" && m.minor >= 5
	}
	return m.major == 3 && m.family == "sonnet" && m.minor >= 7
}

func isAdaptiveThinkingDefault(model string) bool {
	m := parseClaudeModel(model)
	return m != nil && m.major >= 5
}

func (m *claudeModel) is55OrLater() bool {
	return m.in("opus", "sonnet") && (m.major > 5 || m.major == 5 && m.minor >= 5)
}

// IsAlwaysThinkingClaude reports whether thinking cannot be turned off.
func IsAlwaysThinkingClaude(model string) bool {
	m := parseClaudeModel(model)
	return m != nil && (m.in("fable", "mythos") && m.major >= 5 || m.is55OrLater())
}

// rejectsThinkingBudget is rejectsManualThinkingBudget: adaptive thinking is the
// only kind these models take.
func rejectsThinkingBudget(model string) bool {
	m := parseClaudeModel(model)
	return m != nil && (m.major >= 5 || m.family == "opus" && m.major == 4 && m.minor >= 7)
}

// omitsThinkingDisplay holds for the same models.
func omitsThinkingDisplay(model string) bool { return rejectsThinkingBudget(model) }

var commonEfforts = []string{"low", "medium", "high"}

func supportsClaudeEffort(model, effort string) bool {
	if effort == "" {
		return false
	}
	if strings.TrimPrefix(strings.ToLower(js.Trim(model)), "anthropic/") == "claude-mythos-preview" {
		return slices.Contains(commonEfforts, effort) || effort == "max"
	}
	m := parseClaudeModel(model)
	if m == nil {
		return false
	}
	supported := m.major == 5 && (m.in("fable", "mythos", "opus", "sonnet") || m.family == "haiku" && m.minor >= 5) ||
		m.major == 4 && (m.family == "opus" && m.minor >= 5 && m.minor <= 8 || m.family == "sonnet" && m.minor == 6)
	switch {
	case !supported:
		return false
	case slices.Contains(commonEfforts, effort):
		return true
	case effort == "max":
		return !(m.major == 4 && m.family == "opus" && m.minor == 5)
	case effort != "xhigh":
		return false
	}
	return m.major == 5 || m.family == "opus" && m.major == 4 && m.minor >= 7
}

// resolveAnthropicEffort returns Undefined when no effort is sent.
func resolveAnthropicEffort(model string, effort, reasoningEffort any) any {
	if js.Truthy(effort) {
		return effort
	}
	level := js.AsString(reasoningEffort)
	if level == "" {
		return js.Undefined
	}
	if parseClaudeModel(model) != nil {
		if supportsClaudeEffort(model, level) {
			return level
		}
		return js.Undefined
	}
	if slices.Contains(commonEfforts, level) || level == "xhigh" || level == "max" {
		return level
	}
	return js.Undefined
}

func rejectsForcedToolChoice(model string) bool {
	m := parseClaudeModel(model)
	return m != nil && (m.is55OrLater() ||
		m.in("fable", "mythos") && (m.major > 5 || m.major == 5 && m.minor >= 1))
}

func rejectsDisabledThinkingAtEffort(model string, effort any) bool {
	m := parseClaudeModel(model)
	return m != nil && m.major >= 5 && (effort == "xhigh" || effort == "max")
}

func hasTemperatureTopPConflict(model string) bool {
	m := parseClaudeModel(model)
	return m != nil && m.major >= 4
}

func omitsSamplingParams(model string) bool {
	m := parseClaudeModel(model)
	switch {
	case m == nil:
		return false
	case m.major >= 5:
		return true
	case m.family != "opus" || m.major != 4 || m.minor != 7 && m.minor != 8:
		return false
	}
	return m.source != "openRouter" || m.dotSeparator
}

func dropsAssistantPrefill(model string) bool {
	m := parseClaudeModel(model)
	return m != nil && m.source != "openRouter" && (m.major >= 5 || m.major == 4 && m.minor >= 6)
}

var inlineToolModels = []string{
	"claude-opus-4-8", "claude-opus-5", "claude-opus-5-5", "claude-opus-5-6",
	"claude-sonnet-5-5", "claude-sonnet-5-6", "claude-haiku-5-5",
	"claude-fable-5", "claude-fable-5-1", "claude-fable-5-2",
	"claude-mythos-5", "claude-mythos-5-1", "claude-mythos-5-2",
}

func supportsInlineToolChanges(model string) bool {
	m := parseClaudeModel(model)
	if m == nil {
		id := js.Trim(model)
		m = parseClaudeModel(id[strings.LastIndex(id, "/")+1:])
	}
	if m == nil || m.source == "bedrock" {
		return false
	}
	id := "claude-" + m.family + "-" + strconv.Itoa(m.major)
	if m.minor >= 0 {
		id += "-" + strconv.Itoa(m.minor)
	}
	return slices.Contains(inlineToolModels, id)
}
