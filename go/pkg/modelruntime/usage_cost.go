package modelruntime

import (
	"math"
	"math/big"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/usageConverters/utils/computeChatCost.ts.

const (
	creditsPerDollar = 1_000_000
	usdToCNY         = 7.12
	defaultCacheTTL  = "5m"
)

// withCost is withUsageCost. Only Claude's own converter knows the cache TTL.
func (r *reading) withCost(usage *js.Object, withOptions bool) *js.Object {
	if r.price == nil || r.price.Card == nil {
		return usage
	}
	ttl := ""
	if withOptions {
		ttl = r.cacheTTL
	}
	cost, ok := chatCost(r.price.Card, usage, ttl)
	if !ok {
		return usage
	}
	return usage.With("cost", cost)
}

type costContext struct {
	audioRead, audioInput, imageRead bool
}

func number(usage *js.Object, key string) float64 {
	return js.ToNumber(js.Coalesce(usage.Get(key), 0.0))
}

// defined is a count that is 0 when it is left out.
func defined(usage *js.Object, key string) float64 {
	if value := usage.Get(key); !js.IsUndefined(value) {
		return js.ToNumber(value)
	}
	return 0
}

func hasNumber(usage *js.Object, key string) bool { _, ok := isNumber(usage.Get(key)); return ok }

func splitsCache(usage *js.Object) bool {
	return hasNumber(usage, "inputCachedTextTokens") || hasNumber(usage, "inputCachedImageTokens") ||
		hasNumber(usage, "inputCachedAudioTokens") || hasNumber(usage, "inputCachedVideoTokens")
}

// uncached is the part of a modality that was not read from the cache.
func uncached(usage *js.Object, total, cached string) any {
	if !splitsCache(usage) {
		return usage.Get(total)
	}
	n, ok := isNumber(usage.Get(total))
	if !ok {
		return js.Undefined
	}
	return jsMax(n - number(usage, cached))
}

func sumDefined(values ...any) any {
	sum, found := 0.0, false
	for _, value := range values {
		if n, ok := isNumber(value); ok {
			sum, found = sum+n, true
		}
	}
	if !found {
		return js.Undefined
	}
	return sum
}

func textPricedInput(usage *js.Object, context costContext) any {
	audio := js.Undefined
	if !context.audioInput {
		audio = uncached(usage, "inputAudioTokens", "inputCachedAudioTokens")
	}
	return sumDefined(uncached(usage, "inputTextTokens", "inputCachedTextTokens"), audio)
}

func outputTokens(usage *js.Object) any {
	reasoning := usage.Get("outputReasoningTokens")
	if text, ok := isNumber(usage.Get("outputTextTokens")); ok {
		if js.IsUndefined(reasoning) {
			reasoning = 0.0
		}
		return text + js.ToNumber(reasoning)
	}
	if total := usage.Get("totalOutputTokens"); hasNumber(usage, "totalOutputTokens") {
		return total
	}
	if hasNumber(usage, "outputReasoningTokens") {
		return reasoning
	}
	return js.Undefined
}

func textInput(usage *js.Object, context costContext) any {
	tools := number(usage, "inputToolTokens")
	if splitsCache(usage) {
		priced := textPricedInput(usage, context)
		if js.IsUndefined(priced) && tools == 0 {
			return js.Undefined
		}
		return js.ToNumber(js.Coalesce(priced, 0.0)) + tools
	}
	if missed := usage.Get("inputCacheMissTokens"); !js.IsUndefined(missed) {
		audio := 0.0
		if context.audioInput {
			audio = number(usage, "inputAudioTokens")
		}
		return jsMax(js.ToNumber(missed)-audio) + tools
	}
	if hasNumber(usage, "inputCachedTokens") && hasNumber(usage, "totalInputTokens") {
		throw("Error", "Missing inputCacheMissTokens! You can set it by inputCacheMissTokens = totalInputTokens - inputCachedTokens")
	}
	if hasNumber(usage, "inputAudioTokens") {
		known := number(usage, "inputTextTokens") + number(usage, "inputAudioTokens") +
			number(usage, "inputImageTokens") + number(usage, "inputVideoTokens")
		unclassified := jsMax(jsMax(number(usage, "totalInputTokens")-tools) - known)
		return js.ToNumber(js.Coalesce(textPricedInput(usage, context), 0.0)) + unclassified + tools
	}
	if tools > 0 {
		return usage.Get("totalInputTokens")
	}
	return js.Coalesce(uncached(usage, "inputTextTokens", "inputCachedTextTokens"), usage.Get("totalInputTokens"))
}

func textCacheRead(usage *js.Object, context costContext) any {
	if !splitsCache(usage) || !context.audioRead && !context.imageRead {
		return usage.Get("inputCachedTokens")
	}
	if cached, ok := isNumber(usage.Get("inputCachedTokens")); ok {
		if context.audioRead {
			cached -= number(usage, "inputCachedAudioTokens")
		}
		if context.imageRead {
			cached -= number(usage, "inputCachedImageTokens")
		}
		return jsMax(cached)
	}
	image, audio := usage.Get("inputCachedImageTokens"), usage.Get("inputCachedAudioTokens")
	if context.imageRead {
		image = js.Undefined
	}
	if context.audioRead {
		audio = js.Undefined
	}
	return sumDefined(usage.Get("inputCachedTextTokens"), image, audio, usage.Get("inputCachedVideoTokens"))
}

func unitQuantity(unit, usage *js.Object, context costContext) any {
	name := js.AsString(unit.Get("name"))
	if unit.Get("unit") == "millionCharacters" {
		if name == "textInput" {
			return usage.Get("inputCharacters")
		}
		return js.Undefined
	}
	switch name {
	case "textInput":
		return textInput(usage, context)
	case "textInput_cacheRead":
		return textCacheRead(usage, context)
	case "textInput_cacheWrite":
		return usage.Get("inputWriteCacheTokens")
	case "textOutput":
		return outputTokens(usage)
	case "imageInput":
		return uncached(usage, "inputImageTokens", "inputCachedImageTokens")
	case "imageInput_cacheRead":
		return usage.Get("inputCachedImageTokens")
	case "imageOutput":
		return usage.Get("outputImageTokens")
	case "videoInput":
		return uncached(usage, "inputVideoTokens", "inputCachedVideoTokens")
	case "videoGeneration":
		return usage.Get("outputVideoTokens")
	case "audioInput":
		return uncached(usage, "inputAudioTokens", "inputCachedAudioTokens")
	case "audioInput_cacheRead":
		return usage.Get("inputCachedAudioTokens")
	case "audioOutput":
		return usage.Get("outputAudioTokens")
	}
	return js.Undefined
}

func tieredRate(unit *js.Object, quantity float64) float64 {
	tiers, _ := js.AsArray(unit.Get("tiers"))
	for _, item := range tiers {
		limit := js.ToNumber(path(item, "upTo"))
		if path(item, "upTo") == "infinity" {
			limit = math.Inf(1)
		}
		if quantity <= limit {
			return js.ToNumber(path(item, "rate"))
		}
	}
	if len(tiers) == 0 {
		return 0
	}
	return js.ToNumber(path(tiers[len(tiers)-1], "rate"))
}

var (
	rangeSegment   = regexp.MustCompile(`^\[` + jsSpace + `*([\d.]+)` + jsSpace + `*,` + jsSpace + `*([\d.]+|infinity)` + jsSpace + `*\]$`)
	literalSegment = regexp.MustCompile(`^\[([^,]*)\]$`)
)

// jsSpace is \s of a JavaScript regular expression.
const jsSpace = `[\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]`

func matchesSegment(segment string, value any) bool {
	if m := rangeSegment.FindStringSubmatch(segment); m != nil {
		tokens, ok := isNumber(value)
		if !ok {
			return false
		}
		millions, lower, upper := tokens/1_000_000, js.ToNumber(m[1]), math.Inf(1)
		if m[2] != "infinity" {
			upper = js.ToNumber(m[2])
		}
		return (millions > lower || lower == 0 && millions == 0) && millions <= upper
	}
	if m := literalSegment.FindStringSubmatch(segment); m != nil {
		segment = m[1]
	}
	return segment == js.ToString(value)
}

func lookupRate(unit, usage *js.Object, ttl string) float64 {
	lookup := js.AsObject(unit.Get("lookup"))
	params, _ := js.AsArray(lookup.Get("pricingParams"))
	prices := js.AsObject(lookup.Get("prices"))
	if len(params) == 0 {
		return 0
	}
	values, exact := make([]any, len(params)), make([]string, len(params))
	for i, param := range params {
		value := js.Undefined
		switch param {
		case "ttl":
			if ttl != "" {
				value = ttl
			} else if prices.Has(defaultCacheTTL) {
				value = defaultCacheTTL
			}
		case "textInputRange":
			value = js.Coalesce(usage.Get("totalInputTokens"), usage.Get("inputTextTokens"))
		case "textOutputRange":
			value = outputTokens(usage)
		case "thinkingMode":
			value = number(usage, "outputReasoningTokens") > 0
		}
		if js.Nullish(value) {
			return 0
		}
		values[i], exact[i] = value, js.ToString(value)
	}
	price := prices.Get(strings.Join(exact, "_"))
	if js.IsUndefined(price) {
	keys:
		for key, candidate := range prices.All() {
			segments := strings.Split(key, "_")
			if len(segments) != len(values) {
				continue
			}
			for i, segment := range segments {
				if !matchesSegment(segment, values[i]) {
					continue keys
				}
			}
			price = candidate
			break
		}
	}
	rate, _ := isNumber(price)
	return rate
}

// weighedCacheWrites is weighCacheWriteTokens: cache writes counted in those of
// 5 minutes. One that lasts an hour costs 8/5 of them.
func weighedCacheWrites(usage *js.Object) float64 {
	// Without the conversions some processors would round the sum only once.
	return (float64(defined(usage, "inputWriteCacheTokens")*5) + float64(defined(usage, "inputWriteCacheTokens1h")*3)) / 5
}

// quotesOnlyDefaultTTL reports whether a card has a price for each cache
// lifetime but none for an hour.
func quotesOnlyDefaultTTL(unit *js.Object) bool {
	lookup := js.AsObject(unit.Get("lookup"))
	params, _ := js.AsArray(lookup.Get("pricingParams"))
	return slices.Contains(params, any("ttl")) && !js.AsObject(lookup.Get("prices")).Has("1h")
}

// ceilCredits is ceilUsageCredits. It rounds once, after the rate and the
// currency, and takes every number as the decimal it is written as: a product
// rounded on the way could add a credit or lose one. hour is the part of the
// quantity that is cached for an hour, which costs 3/5 more.
func ceilCredits(quantity, rate, exchange, hour float64) float64 {
	amount, okAmount := decimal(quantity)
	long, okLong := decimal(hour)
	price, okPrice := decimal(rate)
	currency, okCurrency := decimal(exchange)
	if !okAmount || !okLong || !okPrice || !okCurrency {
		return math.Ceil((quantity + float64(hour*0.6)) * rate / exchange)
	}
	amount.Add(amount, long.Mul(long, big.NewRat(3, 5)))
	amount.Quo(amount.Mul(amount, price), currency)
	credits, rest := new(big.Int).QuoRem(amount.Num(), amount.Denom(), new(big.Int))
	if rest.Sign() > 0 {
		credits.Add(credits, big.NewInt(1))
	}
	value, _ := new(big.Float).SetInt(credits).Float64()
	return value
}

func decimal(value float64) (*big.Rat, bool) {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return nil, false
	}
	return new(big.Rat).SetString(strconv.FormatFloat(value, 'e', -1, 64))
}

type cachePortion struct {
	tokens float64
	ttl    string
	hour   float64
}

// cachePortions is resolveLookupPortions: a card can have a price for each
// cache lifetime.
func cachePortions(unit, usage *js.Object, quantity float64, ttl string) []cachePortion {
	lookup := js.AsObject(unit.Get("lookup"))
	params, _ := js.AsArray(lookup.Get("pricingParams"))
	hour := usage.Get("inputWriteCacheTokens1h")
	if unit.Get("name") != "textInput_cacheWrite" || js.IsUndefined(hour) || !slices.Contains(params, any("ttl")) {
		return []cachePortion{{quantity, ttl, 0}}
	}
	if quotesOnlyDefaultTTL(unit) {
		return []cachePortion{{quantity, defaultCacheTTL, js.ToNumber(hour)}}
	}
	tokens := js.ToNumber(hour)
	return slices.DeleteFunc([]cachePortion{{quantity - tokens, defaultCacheTTL, 0}, {tokens, "1h", 0}}, func(p cachePortion) bool {
		return !(p.tokens > 0)
	})
}

// chatCost reports false when the price of the call cannot be known.
func chatCost(pricing, usage *js.Object, ttl string) (float64, bool) {
	units, _ := js.AsArray(pricing.Get("units"))
	named := func(name string) bool {
		for _, unit := range units {
			if path(unit, "name") == name {
				return true
			}
		}
		return false
	}
	context := costContext{
		audioRead: named("audioInput_cacheRead"), audioInput: named("audioInput"), imageRead: named("imageInput_cacheRead"),
	}
	if (context.audioInput || context.audioRead) && !hasNumber(usage, "inputCachedAudioTokens") {
		cached, _ := isNumber(usage.Get("inputCachedTokens"))
		audio, _ := isNumber(usage.Get("inputAudioTokens"))
		if cached > 0 && audio > 0 {
			return 0, false
		}
	}
	total, exchange := 0.0, 1.0
	if pricing.Get("currency") == "CNY" {
		exchange = usdToCNY
	}
	for _, item := range units {
		unit := js.AsObject(item)
		quantity, ok := isNumber(unitQuantity(unit, usage, context))
		if !ok {
			continue
		}
		written, hour := unit.Get("name") == "textInput_cacheWrite", 0.0
		if written {
			hour = defined(usage, "inputWriteCacheTokens1h")
		}
		switch unit.Get("strategy") {
		case "fixed":
			if kind := unit.Get("unit"); kind != "millionTokens" && kind != "millionCharacters" {
				throw("Error", "Unsupported chat pricing unit: "+js.ToString(kind))
			}
			total += ceilCredits(quantity, js.ToNumber(unit.Get("rate")), exchange, hour)
		case "tiered":
			priced := quantity
			if written {
				priced = weighedCacheWrites(usage)
			}
			if !(priced <= 0) {
				// The length of the prompt picks the tier.
				tier := priced
				if n := js.Coalesce(usage.Get("totalInputTokens"), usage.Get("inputTextTokens")); !js.Nullish(n) {
					tier = js.ToNumber(n)
				}
				total += ceilCredits(quantity, tieredRate(unit, tier), exchange, hour)
			}
		case "lookup":
			for _, portion := range cachePortions(unit, usage, quantity, ttl) {
				total += ceilCredits(portion.tokens, lookupRate(unit, usage, portion.ttl), exchange, portion.hour)
			}
		}
	}
	return total / creditsPerDollar, true
}

// cacheTTLSeconds is cacheTTLToSeconds.
func cacheTTLSeconds(ttl string) float64 {
	switch ttl {
	case "5m":
		return 300
	case "1h":
		return 3600
	}
	return 0
}

var implicitCacheTTL = []struct {
	pattern *regexp.Regexp
	seconds float64
}{
	{regexp.MustCompile(`^(gpt-|chatgpt-|o\d)`), 3600},
	{regexp.MustCompile(`^(kimi-|moonshot-)`), 300},
	{regexp.MustCompile(`^glm-`), 1800},
	{regexp.MustCompile(`^gemini-`), 1800},
}

// implicitCacheSeconds is resolveImplicitCacheTTLSeconds: how long a model
// family keeps a cache nobody asked for, or 0.
func implicitCacheSeconds(model string) float64 {
	model = strings.ToLower(model)
	model = model[strings.LastIndex(model, "/")+1:]
	for _, family := range implicitCacheTTL {
		if family.pattern.MatchString(model) {
			return family.seconds
		}
	}
	return 0
}
