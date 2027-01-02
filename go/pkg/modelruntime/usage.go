package modelruntime

import (
	"math"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/usageConverters. Usage is kept as the object LobeHub stores.

// path reads nested fields like a?.b?.c.
func path(value any, keys ...string) any {
	for _, key := range keys {
		value = js.AsObject(value).Get(key)
	}
	return value
}

func isNumber(value any) (float64, bool) {
	n, ok := value.(float64)
	return n, ok
}

func finite(value any) (float64, bool) {
	n, ok := value.(float64)
	return n, ok && !math.IsNaN(n) && !math.IsInf(n, 0)
}

// jsMax is Math.max(0, n): not a number stays not a number.
func jsMax(n float64) float64 {
	if n > 0 || n != n {
		return n
	}
	return 0
}

func minus(a any, others ...any) float64 {
	n := js.ToNumber(a)
	for _, other := range others {
		n -= js.ToNumber(other)
	}
	return n
}

// keepUsage is shouldKeepUsageValue.
func keepUsage(key string, value any) bool {
	n, ok := value.(float64)
	if !ok {
		return js.Truthy(value)
	}
	if _, ok := finite(n); !ok {
		return false
	}
	return n != 0 || key == "inputAudioTokens" || key == "inputCacheMissTokens" || key == "inputCachedTokens"
}

func filteredUsage(data *js.Object) *js.Object {
	out := js.Obj()
	for key, value := range data.All() {
		if keepUsage(key, value) {
			out.Set(key, value)
		}
	}
	return out
}

func cacheWriteTokens(details any) any {
	if n, ok := finite(path(details, "cache_write_tokens")); ok {
		return n
	}
	return js.Undefined
}

// cacheMissTokens is resolveOpenAIInputCacheMissTokens.
func cacheMissTokens(explicit, cached, written, total any) any {
	if n, ok := isNumber(explicit); ok {
		return n
	}
	_, hasCached := isNumber(cached)
	_, hasWritten := isNumber(written)
	if !hasCached && !hasWritten {
		return js.Undefined
	}
	return jsMax(minus(total, js.Coalesce(cached, 0.0), js.Coalesce(written, 0.0)))
}

// openAIUsage is convertOpenAIUsage.
func (r *reading) openAIUsage(usage any) *js.Object {
	field := func(keys ...string) any { return path(usage, keys...) }
	audio := field("prompt_tokens_details", "audio_tokens")
	prompt := js.Or(field("prompt_tokens"), 0.0)
	citation := js.Or(field("citation_tokens"), 0.0)
	totalInput := js.Add(citation, prompt)
	cached := js.Coalesce(field("prompt_cache_hit_tokens"), field("prompt_tokens_details", "cached_tokens"))
	written := cacheWriteTokens(field("prompt_tokens_details"))

	output := field("completion_tokens")
	reasoning := js.Or(field("completion_tokens_details", "reasoning_tokens"), 0.0)
	outputAudio := js.Or(field("completion_tokens_details", "audio_tokens"), 0.0)
	outputImage := js.Or(field("completion_tokens_details", "image_tokens"), 0.0)
	outputText, totalOutput := minus(output, reasoning, outputAudio, outputImage), output
	if r.provider == "xai" {
		// xAI counts reasoning apart from completion_tokens.
		outputText, totalOutput = minus(output, outputAudio), js.Add(output, reasoning)
	}
	return r.withCost(filteredUsage(js.Obj(
		"acceptedPredictionTokens", field("completion_tokens_details", "accepted_prediction_tokens"),
		"inputAudioTokens", audio,
		"inputCacheMissTokens", cacheMissTokens(field("prompt_cache_miss_tokens"), cached, written, totalInput),
		"inputCachedTokens", cached,
		"inputCitationTokens", citation,
		"inputTextTokens", jsMax(minus(prompt, js.Coalesce(audio, 0.0))),
		"inputWriteCacheTokens", written,
		"outputAudioTokens", outputAudio,
		"outputImageTokens", outputImage,
		"outputReasoningTokens", reasoning,
		"outputTextTokens", outputText,
		"rejectedPredictionTokens", field("completion_tokens_details", "rejected_prediction_tokens"),
		"totalInputTokens", totalInput,
		"totalOutputTokens", totalOutput,
		"totalTokens", js.Add(citation, field("total_tokens")),
	)), false)
}

// responsesUsage is convertOpenAIResponseUsage.
func (r *reading) responsesUsage(usage any) *js.Object {
	field := func(keys ...string) any { return path(usage, keys...) }
	input, output := js.Or(field("input_tokens"), 0.0), js.Or(field("output_tokens"), 0.0)
	cached := field("input_tokens_details", "cached_tokens")
	written := cacheWriteTokens(field("input_tokens_details"))
	reasoning := js.Or(field("output_tokens_details", "reasoning_tokens"), 0.0)
	return r.withCost(filteredUsage(js.Obj(
		"inputCacheMissTokens", js.Coalesce(cacheMissTokens(js.Undefined, cached, written, input), input),
		"inputCachedTokens", cached,
		"inputTextTokens", input,
		"inputWriteCacheTokens", written,
		"outputImageTokens", js.Or(field("output_tokens_details", "image_tokens"), 0.0),
		"outputReasoningTokens", reasoning,
		"outputTextTokens", minus(output, reasoning),
		"totalInputTokens", input,
		"totalOutputTokens", output,
		"totalTokens", js.Or(field("total_tokens"), 0.0),
	)), false)
}

// anthropicStartUsage is buildAnthropicInitialUsage.
func anthropicStartUsage(usage *js.Object) *js.Object {
	if usage == nil {
		return nil
	}
	input, written, cached := usage.Get("input_tokens"), usage.Get("cache_creation_input_tokens"), usage.Get("cache_read_input_tokens")
	total := input
	if js.Truthy(written) || js.Truthy(cached) {
		total = js.Add(js.Add(js.Or(input, 0.0), js.Or(written, 0.0)), js.Or(cached, 0.0))
	}
	output := usage.Get("output_tokens")
	start := js.Obj(
		"inputCacheMissTokens", input,
		"inputCachedTokens", js.Coalesce(cached, js.Undefined),
		"inputWriteCacheTokens", js.Or(written, js.Undefined),
	)
	if hour, ok := isNumber(path(usage, "cache_creation", "ephemeral_1h_input_tokens")); ok && js.Truthy(written) {
		start.Set("inputWriteCacheTokens1h", hour)
	}
	return start.Assign(js.Obj(
		"totalInputTokens", total,
		"totalOutputTokens", output,
		"totalTokens", js.Add(total, output),
	))
}

// anthropicDeltaUsage is mergeDeltaUsage: message_delta reports totals so far,
// except that zeros do not erase what message_start said.
func (r *reading) anthropicDeltaUsage(previous, usage *js.Object) *js.Object {
	input, cached, written := usage.Get("input_tokens"), usage.Get("cache_read_input_tokens"), usage.Get("cache_creation_input_tokens")
	reported := func(value any) bool { _, ok := isNumber(value); return ok }
	reportsInput := reported(input) || reported(cached) || reported(written)
	reportedInput := js.Add(js.Add(js.Or(input, 0.0), js.Or(cached, 0.0)), js.Or(written, 0.0))
	if previous == nil && !reportsInput && !js.Truthy(usage.Get("output_tokens")) {
		return nil
	}
	base := previous.Clone()
	output := js.Or(js.Or(usage.Get("output_tokens"), previous.Get("totalOutputTokens")), 0.0)
	if reportsInput && (js.ToNumber(reportedInput) > 0 || !js.Truthy(previous.Get("totalInputTokens"))) {
		pick := func(key string, value any) any {
			if reported(value) {
				return value
			}
			return previous.Get(key)
		}
		start := anthropicStartUsage(js.Obj(
			"cache_creation_input_tokens", js.Coalesce(pick("inputWriteCacheTokens", written), nil),
			"cache_read_input_tokens", js.Coalesce(pick("inputCachedTokens", cached), nil),
			"input_tokens", js.Or(pick("inputCacheMissTokens", input), 0.0),
			"output_tokens", output,
		))
		// The split by lifetime only holds for the total it came with.
		if base.Get("inputWriteCacheTokens") != start.Get("inputWriteCacheTokens") {
			base.Delete("inputWriteCacheTokens1h")
		}
		for _, key := range []string{"inputCacheMissTokens", "inputCachedTokens", "inputWriteCacheTokens", "totalInputTokens"} {
			base.Set(key, start.Get(key))
		}
	}
	totalInput := js.Or(base.Get("totalInputTokens"), 0.0)
	total := js.Add(totalInput, output)
	base.Set("totalInputTokens", totalInput).Set("totalOutputTokens", output)
	if js.ToNumber(total) > 0 {
		base.Set("totalTokens", total)
	}
	return r.withCost(r.settleHourWrites(base), true)
}

// settleHourWrites is settleOneHourWrites: writes without a reported split
// have the lifetime the request asked for.
func (r *reading) settleHourWrites(usage *js.Object) *js.Object {
	hour, written := usage.Get("inputWriteCacheTokens1h"), usage.Get("inputWriteCacheTokens")
	if r.cacheTTL != "1h" && js.Truthy(hour) {
		return usage
	}
	rest := usage.Without("inputWriteCacheTokens1h")
	if r.cacheTTL != "1h" || !js.Truthy(written) {
		return rest
	}
	return rest.Set("inputWriteCacheTokens1h", js.Coalesce(hour, written))
}

// googleUsage is convertGoogleAIUsage.
func (r *reading) googleUsage(usage any) *js.Object {
	field := func(key string) any { return path(usage, key) }
	count := func(key, modality string) any {
		details, _ := js.AsArray(field(key))
		for _, item := range details {
			if path(item, "modality") == modality {
				return path(item, "tokenCount")
			}
		}
		return js.Undefined
	}
	prompt, cached := field("promptTokenCount"), field("cachedContentTokenCount")
	missed := js.Undefined
	if p, ok := isNumber(prompt); ok {
		if c, ok := isNumber(cached); ok {
			missed = p - c
		}
	}
	reasoning, toolUse := field("thoughtsTokenCount"), field("toolUsePromptTokenCount")
	candidates := field("candidatesTokenCount")
	if details, ok := js.AsArray(field("candidatesTokensDetails")); ok && js.Nullish(candidates) {
		candidates = 0.0
		for _, item := range details {
			candidates = js.Add(candidates, js.Coalesce(path(item, "tokenCount"), 0.0))
		}
	}
	candidates = js.Coalesce(candidates, 0.0)
	image := js.Coalesce(count("candidatesTokensDetails", "IMAGE"), 0.0)
	text := any(jsMax(minus(candidates, image)))
	if n, ok := isNumber(count("candidatesTokensDetails", "TEXT")); ok && n > 0 {
		text = n
	}
	totalInput := prompt
	if js.Truthy(toolUse) {
		totalInput = js.Add(js.Coalesce(prompt, 0.0), toolUse)
	}
	return r.withCost(js.Obj(
		"inputAudioTokens", count("promptTokensDetails", "AUDIO"),
		"inputCachedAudioTokens", count("cacheTokensDetails", "AUDIO"),
		"inputCachedImageTokens", count("cacheTokensDetails", "IMAGE"),
		"inputCachedTextTokens", count("cacheTokensDetails", "TEXT"),
		"inputCacheMissTokens", missed,
		"inputCachedTokens", cached,
		"inputCachedVideoTokens", count("cacheTokensDetails", "VIDEO"),
		"inputImageTokens", count("promptTokensDetails", "IMAGE"),
		"inputTextTokens", count("promptTokensDetails", "TEXT"),
		"inputToolTokens", toolUse,
		"inputVideoTokens", count("promptTokensDetails", "VIDEO"),
		"outputImageTokens", image,
		"outputReasoningTokens", reasoning,
		"outputTextTokens", text,
		"totalInputTokens", totalInput,
		"totalOutputTokens", js.Add(candidates, js.Coalesce(reasoning, 0.0)),
		"totalTokens", field("totalTokenCount"),
	), false)
}
