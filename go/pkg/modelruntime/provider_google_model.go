package modelruntime

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/google/modelId.ts and thinkingResolver.ts.

var (
	versionedGoogle   = regexp.MustCompile(`^(gemini|gemma)-(\d+)(?:\.(\d+))?(?:[-.:]([a-z][a-z0-9]*(?:[-.:][a-z0-9]+)*))?`)
	geminiNanoBanana  = regexp.MustCompile(`^gemini-nano-banana(?:[-.:](\d+)(?:\.(\d+))?)?(?:[-.:]([a-z][a-z0-9]*(?:[-.:][a-z0-9]+)*))?`)
	legacyGemini      = regexp.MustCompile(`^gemini[-.:]([a-z][a-z0-9]*(?:[-.:][a-z0-9]+)*)`)
	learnLM           = regexp.MustCompile(`^learnlm[-.:]?([a-z0-9]+(?:[-.:][a-z0-9]+)*)?`)
	nanoBanana        = regexp.MustCompile(`^nano-banana[-.:]?([a-z0-9]+(?:[-.:][a-z0-9]+)*)?`)
	modifierSeparator = regexp.MustCompile(`[-.:]`)
	// Models after Gemini 4 have no version number in their name.
	unversionedGemini4 = regexp.MustCompile(`^gemini-helium(?:[-.:]|$)`)
	gemma3             = regexp.MustCompile(`^gemma-3n?(?:[-.:]|$)`)
)

var noSystemInstruction = []string{
	"gemini-2.0-flash-exp", "gemini-2.0-flash-exp-image-generation", "gemini-2.0-flash-preview-image-generation",
	"gemini-2.5-flash-image-preview", "gemini-2.5-flash-image",
}

type googleModel struct {
	raw, id, family string
	// prefixed marks an id that came as google/<id>.
	prefixed, versioned bool
	major, minor        int
	modifiers           []string
}

func (m googleModel) has(modifier string) bool { return slices.Contains(m.modifiers, modifier) }

func (m googleModel) atLeast(major, minor int) bool {
	return m.versioned && (m.major > major || m.major == major && m.minor >= minor)
}

// geminiAtLeast is isGeminiVersionAtLeast.
func (m googleModel) geminiAtLeast(major, minor int) bool {
	if m.family != "gemini" {
		return false
	}
	if unversionedGemini4.MatchString(m.id) {
		return major < 4 || major == 4 && minor == 0
	}
	return m.atLeast(major, minor)
}

func googleModelID(raw string) (id string, prefixed bool) {
	id = strings.ToLower(js.Trim(raw))
	if rest, ok := strings.CutPrefix(id, "google/"); ok {
		return rest, true
	}
	if i := strings.LastIndex(id, "/models/"); i >= 0 {
		return id[i+len("/models/"):], false
	}
	if rest, ok := strings.CutPrefix(id, "models/"); ok {
		return rest, false
	}
	for _, prefix := range []string{"gemini-", "gemma-", "learnlm", "nano-banana"} {
		if strings.HasPrefix(id, prefix) {
			return id, false
		}
	}
	return "", false
}

func parseGoogleModel(raw string) googleModel {
	id, prefixed := googleModelID(raw)
	m := googleModel{raw: raw, id: id, prefixed: prefixed}
	version := func(major, minor string) {
		if major != "" {
			m.versioned = true
			m.major, _ = strconv.Atoi(major)
			m.minor, _ = strconv.Atoi(minor)
		}
	}
	modifiers := ""
	if match := versionedGoogle.FindStringSubmatch(id); match != nil {
		m.family, modifiers = match[1], match[4]
		version(match[2], match[3])
	} else if match := geminiNanoBanana.FindStringSubmatch(id); match != nil {
		m.family, modifiers = "nanoBanana", match[3]
		version(match[1], match[2])
	} else if match := legacyGemini.FindStringSubmatch(id); match != nil {
		m.family, modifiers = "gemini", match[1]
	} else if match := learnLM.FindStringSubmatch(id); match != nil {
		m.family, modifiers = "learnlm", match[1]
	} else if match := nanoBanana.FindStringSubmatch(id); match != nil {
		m.family, modifiers = "nanoBanana", match[1]
	}
	if modifiers != "" {
		m.modifiers = modifierSeparator.Split(modifiers, -1)
	}
	return m
}

// omitsGenerationParams is shouldOmitDeprecatedGoogleGenerationParams.
func (m googleModel) omitsGenerationParams() bool {
	switch m.id {
	case "gemini-3.5-flash-lite", "gemini-flash-latest", "gemini-flash-lite-latest":
		return true
	}
	return m.geminiAtLeast(3, 6)
}

func (m googleModel) omitsSampling() bool { return m.family == "nanoBanana" && m.atLeast(2, 1) }

// IsGoogleImageModel is isGoogleImageResponseModel.
func IsGoogleImageModel(model string) bool { return parseGoogleModel(model).returnsImages() }

func (m googleModel) returnsImages() bool {
	switch {
	case m.id == "gemini-2.0-flash-exp", m.family == "nanoBanana":
		return true
	}
	return m.family == "gemini" && m.has("image") && (m.has("flash") || m.has("pro"))
}

func (m googleModel) versionedNanoBanana() bool { return m.family == "nanoBanana" && m.atLeast(2, 0) }

func (m googleModel) searchesImages() bool {
	return m.id == "gemini-3.1-flash-image" || m.id == "gemini-3.1-flash-image-preview" || m.versionedNanoBanana()
}

// searchesWithImages is supportsGoogleSearchOnImageResponseModel.
func (m googleModel) searchesWithImages() bool {
	return m.versionedNanoBanana() || m.family == "gemini" && m.returnsImages() && m.atLeast(3, 0)
}

func (m googleModel) takesSystemInstruction() bool {
	return !slices.Contains(noSystemInstruction, m.id) && !gemma3.MatchString(m.id) && !(m.prefixed && m.returnsImages())
}

func (m googleModel) takesThinking() bool { return m.takesSystemInstruction() && m.family != "learnlm" }

// takesThinkingLevel is isGemini3Model.
func (m googleModel) takesThinkingLevel() bool {
	switch m.id {
	case "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-pro-latest":
		return true
	}
	return m.geminiAtLeast(3, 0) || m.family == "gemma" && m.atLeast(4, 0) || m.versionedNanoBanana()
}

// thinksByDefault is isThinkingEnabledModel.
func (m googleModel) thinksByDefault() bool {
	switch {
	case strings.Contains(strings.ToLower(m.raw), "thinking"):
		return true
	case m.family == "nanoBanana":
		return m.has("pro")
	}
	return m.family == "gemini" && m.versioned && (m.has("pro") || m.has("flash") && !m.has("lite"))
}

// thinkingBudget is resolveGoogleThinkingBudget.
func (m googleModel) thinkingBudget(value any) any {
	const flashMax, proMax = 24_576, 32_768
	budget, set := value.(float64)
	raw := strings.ToLower(m.raw)
	low := func() any {
		switch {
		case !set:
			return 0.0
		case budget == -1 || budget == 0:
			return budget
		}
		return math.Min(math.Max(budget, 512), flashMax)
	}
	flash := func() any {
		switch {
		case !set:
			return -1.0
		case budget == -1 || budget == 0:
			return budget
		}
		return math.Min(math.Max(budget, 0), flashMax)
	}
	pro := func() any {
		if !set || budget == -1 {
			return -1.0
		}
		return math.Min(math.Max(budget, 128), proMax)
	}
	versioned := m.family == "gemini" && m.versioned
	switch {
	case strings.Contains(raw, "robotics-er-1.5-preview"), strings.Contains(raw, "flash-lite-latest"):
		return low()
	case strings.Contains(raw, "flash-latest"):
		return flash()
	case strings.Contains(raw, "pro-latest"):
		return pro()
	case versioned && m.has("flash") && m.has("lite"):
		return low()
	case versioned && m.has("flash"):
		return flash()
	case versioned && m.has("pro"):
		return pro()
	case !set:
		return js.Undefined
	}
	return math.Min(budget, flashMax)
}

// thinkingConfig is resolveGoogleThinkingConfig. The API takes a level or a
// budget, not both. It returns nil when there is nothing to send.
func (m googleModel) thinkingConfig(budget, level any) *js.Object {
	resolved, sentLevel := js.Undefined, js.Undefined
	if m.takesThinkingLevel() {
		if js.Truthy(level) {
			sentLevel = level
		} else if !js.Nullish(budget) {
			resolved = m.thinkingBudget(budget)
		}
	} else {
		resolved = m.thinkingBudget(budget)
	}
	include := js.Undefined
	if js.Truthy(budget) || js.Truthy(level) || m.thinksByDefault() {
		if amount, ok := resolved.(float64); ok && amount != 0 || !ok && js.Truthy(level) {
			include = true
		}
	}
	if js.IsUndefined(include) && js.IsUndefined(resolved) && js.IsUndefined(sentLevel) {
		return nil
	}
	return js.Obj("includeThoughts", include, "thinkingBudget", resolved, "thinkingLevel", sentLevel)
}
