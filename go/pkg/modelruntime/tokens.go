package modelruntime

import (
	"fmt"
	"iter"
	"math"
	"strings"
	"unicode"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of packages/token-estimator and the tokenx version it pins. The output
// limit of some vendors is cut to what the estimate leaves, so the number has
// to match exactly.

const mediaTokens = 1000

func isTokenPunctuation(r rune) bool {
	return r < 0x80 && strings.IndexByte(".,!?;(){}[]<>:/\\|@#$%^&*+=`~_\"-", byte(r)) >= 0
}

func isCJK(r rune) bool {
	switch {
	case r < 0x1100:
		return false
	case r <= 0x11FF, r >= 0x2E80 && r <= 0x2EFF, r >= 0x3000 && r <= 0x30FF, r >= 0x3130 && r <= 0x318F,
		r >= 0x31C0 && r <= 0x31EF, r >= 0x3200 && r <= 0x4DBF, r >= 0x4E00 && r <= 0x9FFF,
		r >= 0xA960 && r <= 0xA97F, r >= 0xAC00 && r <= 0xD7FF,
		r >= 0xFF00 && r <= 0xFFEF:
		return true
	}
	return false
}

type tokenClass int

const (
	wordClass tokenClass = iota
	spaceClass
	punctuationClass
)

func classOf(r rune) tokenClass {
	if js.IsSpace(r) {
		return spaceClass
	}
	if isTokenPunctuation(r) {
		return punctuationClass
	}
	return wordClass
}

// segment is one run of characters of the same class.
type segment struct {
	class                                         tokenClass
	points, units, kana                           int
	german, romance, slavic, cyrillic, greek, cjk bool
	// structured is a line break followed by more white space.
	structured, afterBreak bool
	digits, pictographic   bool
}

func (s *segment) add(r rune) {
	first := s.points == 0
	s.points++
	s.units++
	if r > 0xFFFF {
		s.units++
	}
	switch s.class {
	case punctuationClass:
		return
	case spaceClass:
		s.structured = s.structured || s.afterBreak
		s.afterBreak = r == '\n'
		return
	}
	digit := r >= '0' && r <= '9'
	s.digits = digit && (first || s.digits)
	if r < 0x80 {
		s.pictographic = s.pictographic && !first && digit
		return
	}
	s.pictographic = (first || s.pictographic) && (unicode.Is(pictographs, r) || !first && unicode.Is(emojiComponents, r))
	if r > 0xFFFF {
		return
	}
	s.german = s.german || unicode.Is(germanLetters, r)
	s.romance = s.romance || unicode.Is(romanceLetters, r)
	s.slavic = s.slavic || unicode.Is(slavicLetters, r)
	s.cyrillic = s.cyrillic || unicode.Is(cyrillicLetters, r)
	s.greek = s.greek || unicode.Is(greekLetters, r)
	s.cjk = s.cjk || isCJK(r)
	if r >= 0x3040 && r <= 0x30FF {
		s.kana++
	}
}

func ceilDiv(n int, by float64) int { return int(math.Ceil(float64(n) / by)) }

func (s *segment) tokens() int {
	switch {
	case s.points == 0:
		return 0
	case s.class == spaceClass:
		if s.structured {
			return 1
		}
		return 0
	case s.german:
		return ceilDiv(s.points, 2.6)
	case s.romance:
		return ceilDiv(s.points, 3)
	case s.slavic:
		return ceilDiv(s.points, 2.5)
	case s.cyrillic:
		return ceilDiv(s.points, 4)
	case s.greek:
		return ceilDiv(s.points, 2.75)
	case s.pictographic:
		return ceilDiv(s.points, 0.75)
	case s.cjk:
		return s.points - s.kana + ceilDiv(s.kana, 1.35)
	case s.digits:
		return ceilDiv(s.units, 3)
	case s.units <= 3:
		return 1
	case s.class == punctuationClass:
		return ceilDiv(s.units, 2)
	}
	return ceilDiv(s.units, 6)
}

// segments cuts a text into its runs of characters of one class.
func segments(text string) iter.Seq[*segment] {
	return func(yield func(*segment) bool) {
		var current segment
		for r := range js.CodePoints(text) {
			if class := classOf(r); class != current.class || current.points == 0 {
				if current.points > 0 && !yield(&current) {
					return
				}
				current = segment{class: class}
			}
			current.add(r)
		}
		if current.points > 0 {
			yield(&current)
		}
	}
}

func textTokens(text string) int {
	total := 0
	for run := range segments(text) {
		total += run.tokens()
	}
	return total
}

func valueTokens(value any) int {
	if js.Nullish(value) {
		return 0
	}
	if text, ok := value.(string); ok {
		return textTokens(text)
	}
	return textTokens(string(js.Stringify(value)))
}

// inputTokens is estimateChatRequestInputTokens without options.
func inputTokens(messages []any, tools any) int {
	total := valueTokens(tools)
	for _, item := range messages {
		message := js.AsObject(item)
		for _, key := range []string{"role", "name", "tool_call_id", "tool_calls"} {
			total += valueTokens(message.Get(key))
		}
		total += valueTokens(js.AsObject(message.Get("reasoning")).Get("content"))
		parts, ok := js.AsArray(message.Get("content"))
		if !ok {
			total += valueTokens(message.Get("content"))
			continue
		}
		for _, item := range parts {
			switch part := js.AsObject(item); part.Get("type") {
			case "text":
				total += valueTokens(part.Get("text"))
			case "image_url", "video_url", "audio_url":
				total += mediaTokens
			default:
				total += valueTokens(item)
			}
		}
	}
	return total
}

const contextTooLong = "ExceededContextWindow"

func contextExceeded(model string, tokens int, window float64) error {
	return &RefusedError{
		Type:    contextTooLong,
		Message: fmt.Sprintf("about %d prompt tokens do not fit the %.0f token window of %s", tokens, window, model),
	}
}

// fitContext is assertContextWithinWindow against one vendor's models.
func (c *conversion) fitContext(payload *js.Object, vendor string) error {
	id := js.AsString(payload.Get("model"))
	model := c.catalog().find(vendor, id)
	if model == nil || model.ContextWindow == 0 {
		return nil
	}
	messages, _ := js.AsArray(payload.Get("messages"))
	if tokens := inputTokens(messages, payload.Get("tools")); float64(tokens) > model.ContextWindow {
		return contextExceeded(id, tokens, model.ContextWindow)
	}
	return nil
}

// safeMaxTokens is resolveSafeMaxTokens: the model's output limit, cut to the
// room the prompt leaves.
func (c *conversion) safeMaxTokens(payload *js.Object, vendor string) (any, error) {
	if limit := payload.Get("max_tokens"); !js.IsUndefined(limit) {
		return limit, nil
	}
	id := js.AsString(payload.Get("model"))
	model := c.catalog().find(vendor, id)
	if model == nil {
		return js.Undefined, nil
	}
	if model.ContextWindow == 0 {
		return model.MaxOutput, nil
	}
	messages, _ := js.AsArray(payload.Get("messages"))
	tokens := inputTokens(messages, payload.Get("tools"))
	remaining := model.ContextWindow - float64(tokens) - 1024
	if remaining < 1024 {
		return nil, contextExceeded(id, tokens, model.ContextWindow)
	}
	if limit, ok := model.MaxOutput.(float64); ok {
		return math.Min(limit, remaining), nil
	}
	return remaining, nil
}

// TextTokens estimates the tokens of a text the way LobeHub does.
func TextTokens(text string) int { return textTokens(text) }

// HeadTokens is the beginning of a text that fits the limit, which is above
// zero: sliceByTokens(text, 0, limit) of tokenx.
func HeadTokens(text string, limit float64) string {
	at, units := 0.0, 0
	for run := range segments(text) {
		if at >= limit {
			break
		}
		tokens := float64(run.tokens())
		if room := limit - at; room < tokens {
			// In this order, as the rounding shows.
			units += int(math.Ceil(room / tokens * float64(run.units)))
			break
		}
		units += run.units
		at += tokens
	}
	return js.Slice(text, 0, units)
}
