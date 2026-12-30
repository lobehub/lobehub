package modelruntime

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/openai/modelId.ts.

type gptModel struct {
	id           string
	openRouter   bool
	major, minor int // minor is -1 when the id has none
	modifiers    []string
}

var gptPattern = regexp.MustCompile(`^gpt-(\d)(?:\.(\d+))?(?:\b|[-.:])(?:-([a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*))?`)

func normalizeModelID(model string) string { return strings.ToLower(js.Trim(model)) }

func normalizeOpenAIModel(model string) string {
	id := normalizeModelID(model)
	if rest, ok := strings.CutPrefix(id, "codex/"); ok {
		return rest
	}
	return strings.TrimPrefix(id, "openai/")
}

func parseGPT(model string) *gptModel {
	id := normalizeOpenAIModel(model)
	match := gptPattern.FindStringSubmatch(id)
	if match == nil {
		return nil
	}
	parsed := &gptModel{id: id, openRouter: strings.HasPrefix(normalizeModelID(model), "openai/"), minor: -1}
	parsed.major, _ = strconv.Atoi(match[1])
	if match[2] != "" {
		parsed.minor, _ = strconv.Atoi(match[2])
	}
	if match[3] != "" {
		parsed.modifiers = strings.Split(match[3], "-")
	}
	return parsed
}

func (m *gptModel) has(modifier string) bool { return slices.Contains(m.modifiers, modifier) }

// reasoningGPT is GPT-5 and later, nil for anything else.
func reasoningGPT(model string) *gptModel {
	if m := parseGPT(model); m != nil && m.major >= 5 {
		return m
	}
	return nil
}

func responsesGPT(model string) *gptModel {
	if m := reasoningGPT(model); m != nil && !m.openRouter {
		return m
	}
	return nil
}

var responsesOnlyModels = []string{
	"o1-pro", "o1-pro-2025-03-19", "o3-deep-research", "o3-deep-research-2025-06-26", "o3-pro", "o3-pro-2025-06-10",
	"o4-mini-deep-research", "o4-mini-deep-research-2025-06-26", "codex-mini-latest", "computer-use-preview",
	"computer-use-preview-2025-03-11",
}

func isResponsesModel(model string) bool {
	if slices.Contains(responsesOnlyModels, model) {
		return true
	}
	m := responsesGPT(model)
	switch {
	case m == nil || m.has("chat"):
		return false
	case m.has("codex"), m.has("pro"), m.id == "gpt-5-mini", m.id == "gpt-5-mini-2025-08-07", m.major >= 6:
		return true
	}
	return m.minor >= 2
}

// anchorsGPTTools is isToolAnchoringGPTModel.
func anchorsGPTTools(model string) bool {
	m := responsesGPT(model)
	return m != nil && !m.has("chat") && (m.major >= 6 || m.minor >= 6)
}

func isGPTPro(model string) bool {
	m := responsesGPT(model)
	return m != nil && m.has("pro")
}

var (
	reasoningSeries   = regexp.MustCompile(`^(?:o[134]|codex|computer-use)(?:$|[-.:])`)
	computerUseSeries = regexp.MustCompile(`^computer-use(?:$|[-.:])`)
	flexSeries        = regexp.MustCompile(`^(?:o3|o4-mini)(?:$|[-.:])`)
	o3Mini            = regexp.MustCompile(`^o3-mini(?:$|[-.:])`)
	keyedSeries       = regexp.MustCompile(`^o\d`)
)

func isOpenAIReasoningModel(model string) bool {
	return reasoningGPT(model) != nil || reasoningSeries.MatchString(normalizeOpenAIModel(model))
}

func isComputerUse(model string) bool {
	return computerUseSeries.MatchString(normalizeOpenAIModel(model))
}

func supportsFlexTier(model string) bool {
	id := normalizeOpenAIModel(model)
	return reasoningGPT(model) != nil || !o3Mini.MatchString(id) && flexSeries.MatchString(id)
}

var (
	noDeveloperRoleModels = []string{"o1-preview", "o1-preview-2024-09-12", "o1-mini", "o1-mini-2024-09-12"}
	noStreamModels        = []string{
		"o1", "o1-2024-12-17", "o1-pro", "o1-pro-2025-03-19", "computer-use-preview", "computer-use-preview-2025-03-11",
	}
)

// NeverStreams reports whether a model is only asked for one document.
func NeverStreams(model string) bool { return slices.Contains(noStreamModels, model) }
