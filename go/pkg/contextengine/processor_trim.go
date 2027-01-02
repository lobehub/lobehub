package contextengine

import (
	"cmp"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/tokenestimator"
)

// Old tool results are shortened once they cost more than losing the prompt
// cache. What was cut is replayed turn by turn from the start of the history,
// so the same history always gives the same text and the cache survives.

const (
	localSystem  = "lobe-local-system"
	cloudSandbox = "lobe-cloud-sandbox"
	webBrowsing  = "lobe-web-browsing"

	commandKeepChars    = 500
	crawlKeepChars      = 1000
	imageCharEquivalent = 5000
	keepRecentMessages  = 20
	minTotalToolChars   = 100_000
	pageTextKeepChars   = 1000
	toolCallArgMaxChars = 2000
	warmRemainingSteps  = 20
	warmSafetyMargin    = 1.5
	webHistoryTokens    = 12_000
	webTrimNotice       = "[web result trimmed]"
)

type cacheEconomics struct{ readPrice, ttlMillis, writePrice float64 }

func economicsOf(provider string) cacheEconomics {
	switch provider {
	case "deepseek":
		return cacheEconomics{0.25, 3_600_000, 1}
	case "google":
		return cacheEconomics{0.25, 300_000, 1}
	case "openai":
		return cacheEconomics{0.5, 300_000, 1}
	}
	return cacheEconomics{0.1, 300_000, 1.25}
}

func isFileSystem(identifier any) bool {
	return identifier == localSystem || identifier == cloudSandbox
}

type trimCandidate struct {
	index int
	rule  string
	// content replaces a tool result. A trimmed call has the other fields.
	isCall           bool
	content          string
	saved            int
	tools, toolCalls []any
}

type readWindow struct {
	index int
	// Bounds are whatever the tool call holds, so they stay loosely typed.
	start, end any
	truncated  bool
}

type webEntry struct {
	stage  string
	tokens int
}

// trimReplay is what is known about the history after replaying some turns.
type trimReplay struct {
	messages        []any
	closedToolChars int
	lastWrite       map[string]int
	reads           map[string][]readWindow
	untrimmedReads  map[string][]readWindow
	rawChars        []int
	scanned         int
	saved           ordered[int]
	pending         ordered[*trimCandidate]
	web             ordered[webEntry]
	webScanned      int
	webTokens       int
}

// ordered is a JavaScript Map with message indexes as keys.
type ordered[V any] struct {
	keys   []int
	values map[int]V
}

func (m *ordered[V]) get(key int) (V, bool) {
	value, ok := m.values[key]
	return value, ok
}

func (m *ordered[V]) set(key int, value V) {
	if m.values == nil {
		m.values = map[int]V{}
	}
	if _, ok := m.values[key]; !ok {
		m.keys = append(m.keys, key)
	}
	m.values[key] = value
}

func (m *ordered[V]) delete(key int) {
	if _, ok := m.values[key]; ok {
		delete(m.values, key)
		m.keys = slices.DeleteFunc(m.keys, func(k int) bool { return k == key })
	}
}

func imageCount(message object) int {
	return len(list(obj(message.Get("pluginState")).Get("images")))
}

func charsOf(value any) int {
	if s, ok := isString(value); ok {
		return js.Units(s)
	}
	if js.Nullish(value) {
		return 0
	}
	return js.Units(string(js.Stringify(value)))
}

func argumentChars(message object) int {
	chars := 0
	for _, tool := range list(message.Get("tools")) {
		chars += charsOf(obj(tool).Get("arguments"))
	}
	for _, call := range list(message.Get("tool_calls")) {
		chars += charsOf(obj(obj(call).Get("function")).Get("arguments"))
	}
	return chars
}

func splitToolName(name string) (identifier, api any) {
	if strings.Contains(name, toolNameSeparator) {
		parts := strings.Split(name, toolNameSeparator)
		return parts[0], parts[1]
	}
	if at := strings.IndexByte(name, '.'); at > 0 {
		return name[:at], name[at+1:]
	}
	return nil, nil
}

// parsedArguments returns the arguments as an object or a list.
func parsedArguments(arguments any) any {
	if raw, ok := isString(arguments); ok {
		arguments, _ = js.Parse(raw)
	}
	switch arguments.(type) {
	case object, []any:
		return arguments
	}
	return nil
}

func pathOf(message object) string {
	if path := js.AsString(obj(message.Get("pluginState")).Get("path")); path != "" {
		return path
	}
	arguments := obj(parsedArguments(obj(message.Get("plugin")).Get("arguments")))
	return js.AsString(first(arguments.Get("path"), arguments.Get("file_path")))
}

func pathKey(message object) string {
	path := pathOf(message)
	if path == "" {
		return ""
	}
	return text(first(obj(message.Get("plugin")).Get("identifier"), "")) + ":" + path
}

func coverageOf(message object) readWindow {
	plugin, state := obj(message.Get("plugin")), obj(message.Get("pluginState"))
	arguments := obj(parsedArguments(plugin.Get("arguments")))
	w := readWindow{truncated: state.Get("truncated") == true}
	for _, source := range []any{state.Get("loc"), arguments.Get("loc")} {
		if loc := list(source); len(loc) == 2 {
			w.start, w.end = loc[0], loc[1]
			return w
		}
	}
	if plugin.Get("identifier") != cloudSandbox {
		w.start, w.end = 0.0, 200.0
		if js.Truthy(arguments.Get("fullContent")) {
			w.end = math.Inf(1)
		}
		return w
	}
	start, hasStart := number(state.Get("startLine"))
	end, hasEnd := number(state.Get("endLine"))
	total, hasTotal := number(state.Get("totalLines"))
	if !hasStart {
		start = 1
	}
	w.start = max(start-1, 0)
	switch {
	case hasEnd && hasTotal:
		w.end = min(end, total)
	case hasEnd:
		w.end = end
	case hasTotal:
		w.end = total
	default:
		w.end = math.Inf(1)
	}
	return w
}

// atMost is `a <= b`.
func atMost(a, b any) bool {
	x, xText := isString(a)
	y, yText := isString(b)
	if xText && yText {
		return slices.Compare(js.ToUnits(x), js.ToUnits(y)) <= 0
	}
	return toNumber(a) <= toNumber(b)
}

func toNumber(value any) float64 {
	switch value := value.(type) {
	case nil:
		return 0
	case bool:
		if value {
			return 1
		}
		return 0
	case float64:
		return value
	case string:
		if n, ok := js.Number(value); ok {
			return n
		}
	}
	return math.NaN()
}

func epochMillis(value any) (float64, bool) {
	switch value := value.(type) {
	case float64:
		return value, !math.IsInf(value, 0) && !math.IsNaN(value)
	case string:
		millis := js.ParseDate(value)
		return millis, !math.IsNaN(millis)
	}
	return 0, false
}

// trimStaleResults is StaleToolResultTrimProcessor.
func (e *engine) trimStaleResults(s *state) *state {
	if e.params.staleTrim == false {
		return s
	}
	r := &trimReplay{messages: s.messages, lastWrite: map[string]int{}, reads: map[string][]readWindow{}, untrimmedReads: map[string][]readWindow{}, rawChars: []int{0}}
	turns := e.params.cacheTurns()
	var triggers []int
	for i, item := range s.messages {
		message := obj(item)
		_, marked := turns[js.AsString(message.Get("id"))]
		if role(message) == "user" && obj(message.Get("meta")).Get("virtualLastUser") != true && (marked || obj(message.Get("metadata")).Get("steer") != true) {
			triggers = append(triggers, i)
		}
		r.rawChars = append(r.rawChars, r.rawChars[i]+charsOf(message.Get("content"))+argumentChars(message)+imageCount(message)*imageCharEquivalent)
	}
	if triggers == nil {
		triggers = []int{-1}
	}
	trimmed := map[int]*trimCandidate{}
	carried := 0
	var current turnPlan
	for _, trigger := range triggers {
		carried = len(trimmed)
		var cache cacheTurn
		if trigger >= 0 {
			cache = turns[js.AsString(obj(s.messages[trigger]).Get("id"))]
		}
		current = r.planTurn(trigger, e.params.provider, cache)
		current.accepted = r.budgetWeb(trigger, current.accepted)
		var touched []string
		for _, candidate := range current.accepted {
			trimmed[candidate.index] = candidate
			r.pending.delete(candidate.index)
			r.saved.set(candidate.index, r.savedBy(candidate))
			touched = append(touched, pathKey(obj(s.messages[candidate.index])))
		}
		for _, key := range touched {
			if reads, ok := r.untrimmedReads[key]; ok {
				r.untrimmedReads[key] = slices.DeleteFunc(slices.Clone(reads), func(read readWindow) bool { return trimmed[read.index] != nil })
			}
		}
	}
	if len(trimmed) == 0 && current.skipped == nil {
		return s
	}
	s = s.clone()
	if len(trimmed) == 0 {
		s.metadata.Set("staleToolResultTrim", current.skipped)
		return s
	}
	saved, byRule := 0, js.Obj()
	for i, item := range s.messages {
		candidate, message := trimmed[i], obj(item)
		if candidate == nil {
			continue
		}
		saved += r.savedBy(candidate)
		count, _ := number(byRule.Get(candidate.rule))
		byRule.Set(candidate.rule, count+1)
		if candidate.isCall {
			next := message.Clone()
			if candidate.tools != nil {
				next.Set("tools", candidate.tools)
			}
			if candidate.toolCalls != nil {
				next.Set("tool_calls", candidate.toolCalls)
			}
			s.messages[i] = next
			continue
		}
		pluginState := message.Get("pluginState")
		if state := obj(pluginState); js.Truthy(state.Get("images")) {
			pluginState = state.With("images", js.Undefined)
		}
		s.messages[i] = message.With("content", candidate.content, "pluginState", pluginState)
	}
	report, warm, gap := js.Obj(), any(js.Undefined), any(js.Undefined)
	if current.skipped != nil {
		report = current.skipped.Clone()
		warm, gap = report.Get("cacheWarm"), report.Get("gapMs")
	} else if current.planned {
		warm = current.warm
		if current.hasGap {
			gap = current.gap
		}
	}
	report.Set("byRule", byRule).Set("cacheWarm", warm).Set("carriedMessages", float64(carried)).Set("gapMs", gap).
		Set("savedChars", float64(saved)).Set("trimmedMessages", float64(len(trimmed)))
	s.metadata.Set("staleToolResultTrim", report)
	return s
}

func (r *trimReplay) savedBy(candidate *trimCandidate) int {
	if candidate.isCall {
		return candidate.saved
	}
	message := obj(r.messages[candidate.index])
	return js.Units(js.AsString(message.Get("content"))) - js.Units(candidate.content) + imageCount(message)*imageCharEquivalent
}

type turnPlan struct {
	accepted []*trimCandidate
	planned  bool
	warm     bool
	gap      float64
	hasGap   bool
	skipped  object
}

func (r *trimReplay) planTurn(trigger int, provider string, cache cacheTurn) turnPlan {
	prices := economicsOf(cmp.Or(cache.provider, provider))
	if cache.hour {
		prices.writePrice = 2
	}
	boundary := max(0, len(r.messages)-keepRecentMessages)
	if trigger >= 0 {
		boundary = max(0, trigger+1-keepRecentMessages)
	}
	firstNew := r.scanned
	var affected []int
	touch := func(index int) {
		if index < firstNew && !slices.Contains(affected, index) {
			affected = append(affected, index)
		}
	}
	for index := firstNew; index < boundary; index++ {
		message := obj(r.messages[index])
		if role(message) == "assistant" {
			r.closedToolChars += argumentChars(message)
			continue
		}
		if role(message) != "tool" {
			continue
		}
		r.closedToolChars += js.Units(js.AsString(message.Get("content"))) + imageCount(message)*imageCharEquivalent
		plugin := obj(message.Get("plugin"))
		if js.Truthy(message.Get("pluginError")) || !isFileSystem(plugin.Get("identifier")) {
			continue
		}
		key := pathKey(message)
		if key == "" {
			continue
		}
		switch plugin.Get("apiName") {
		case "writeFile", "editFile":
			r.lastWrite[key] = index
			for _, read := range r.untrimmedReads[key] {
				if pending, ok := r.pending.get(read.index); !ok || pending.rule != "readSupersededByWrite" {
					touch(read.index)
				}
			}
		case "readFile":
			window := coverageOf(message)
			window.index = index
			r.reads[key] = append(r.reads[key], window)
			if !window.truncated {
				for _, read := range r.untrimmedReads[key] {
					if _, ok := r.pending.get(read.index); !ok && atMost(window.start, read.start) && atMost(read.end, window.end) {
						touch(read.index)
					}
				}
			}
			r.untrimmedReads[key] = append(r.untrimmedReads[key], window)
		}
	}
	r.scanned = max(r.scanned, boundary)
	for _, index := range affected {
		r.refresh(index)
	}
	for index := firstNew; index < boundary; index++ {
		if kind := role(obj(r.messages[index])); kind == "tool" || kind == "assistant" {
			r.refresh(index)
		}
	}
	if r.closedToolChars < minTotalToolChars || len(r.pending.keys) == 0 {
		return turnPlan{}
	}
	plan := turnPlan{planned: true}
	potential, firstCandidate := 0, math.MaxInt
	for _, index := range r.pending.keys {
		candidate := r.pending.values[index]
		plan.accepted = append(plan.accepted, candidate)
		potential += r.savedBy(candidate)
		firstCandidate = min(firstCandidate, index)
	}
	if trigger > 0 {
		triggered, ok := epochMillis(obj(r.messages[trigger]).Get("createdAt"))
		previous, known := epochMillis(obj(r.messages[trigger-1]).Get("createdAt"))
		if ok && known {
			plan.gap, plan.hasGap = triggered-previous, true
		}
	}
	plan.warm = plan.hasGap && plan.gap <= prices.ttlMillis
	if cache.warm != nil {
		plan.warm = *cache.warm
	}
	if !plan.warm {
		return plan
	}
	trimmedInSpan := 0
	for _, index := range r.saved.keys {
		if index >= firstCandidate && index < trigger {
			trimmedInSpan += r.saved.values[index]
		}
	}
	total := float64(r.rawChars[trigger] - r.rawChars[firstCandidate] - trimmedInSpan)
	// The conversions keep the compiler from fusing the operations.
	gain := float64(warmRemainingSteps*potential) * prices.readPrice
	cost := float64((total-float64(potential))*prices.writePrice) - float64(total*prices.readPrice)
	if gain > float64(cost*warmSafetyMargin) {
		return plan
	}
	return turnPlan{skipped: js.Obj("byRule", js.Obj(), "cacheWarm", true, "gapMs", plan.gap, "gainEstimate", gain, "potentialSavedChars", float64(potential),
		"rewriteCostEstimate", cost, "savedChars", 0.0, "skippedReason", "warm-cache", "trimmedMessages", 0.0)}
}

// refresh works out again what a message would be cut to.
func (r *trimReplay) refresh(index int) {
	if _, done := r.saved.get(index); done {
		return
	}
	r.pending.delete(index)
	message := obj(r.messages[index])
	if role(message) == "assistant" {
		if candidate := trimCalls(message); candidate != nil {
			candidate.index = index
			r.pending.set(index, candidate)
		}
		return
	}
	content := js.AsString(message.Get("content"))
	if content == "" || js.Truthy(message.Get("pluginError")) {
		return
	}
	next, rule := r.trimResult(message, index, content)
	if rule == "" || next == content || imageCount(message) == 0 && js.Units(next) >= js.Units(content) {
		return
	}
	r.pending.set(index, &trimCandidate{index: index, rule: rule, content: next})
}

func (r *trimReplay) trimResult(message object, index int, content string) (string, string) {
	plugin := obj(message.Get("plugin"))
	identifier, api := plugin.Get("identifier"), js.AsString(plugin.Get("apiName"))
	length := js.Units(content)
	switch {
	case isFileSystem(identifier) && api == "readFile":
		path, key := pathOf(message), pathKey(message)
		if path == "" {
			return "", ""
		}
		if written, ok := r.lastWrite[key]; ok && written > index {
			return "[readFile result trimmed: " + path + " — superseded by a later write to this file. Call readFile again if you need the current content.]", "readSupersededByWrite"
		}
		own := coverageOf(message)
		if slices.ContainsFunc(r.reads[key], func(w readWindow) bool {
			return !w.truncated && w.index > index && atMost(w.start, own.start) && atMost(own.end, w.end)
		}) {
			return fmt.Sprintf("[readFile result trimmed: %s (lines %s-%s) — the same range was read again later. Refer to the newer read, or call readFile again if needed.]",
				path, text(own.start), text(own.end)), "readSupersededByRead"
		}
	case identifier == "lobe-browser" && api == "snapshot":
		return "[browser snapshot result trimmed — stale page state. Take a new snapshot if you need the current page.]", "staleBrowserPage"
	case identifier == "lobe-browser" && api == "readPage" && length > pageTextKeepChars:
		return fmt.Sprintf("%s\n[... trimmed %d chars of an earlier readPage result. Call readPage again on the page if you need the full text.]",
			js.Head(content, pageTextKeepChars), length-pageTextKeepChars), "stalePageText"
	case identifier == webBrowsing && isCrawl(api) && length > crawlKeepChars:
		return webExcerpt(content, crawlKeepChars, false, "[... trimmed stale web-browsing result. Search or crawl again if you need the full content.]"), "staleCrawlResult"
	case identifier == "lobe-message" && (api == "readMessages" || api == "searchMessages") && imageCount(message) > 0:
		return fmt.Sprintf("%s\n[%d image(s) from this %s result are no longer attached. Call %s again if you need to see them.]", content, imageCount(message), api, api), "staleMessageImages"
	case identifier == "builtin-computer-use" && imageCount(message) > 0:
		earlier := ""
		for _, artifact := range list(obj(obj(message.Get("pluginState")).Get("output")).Get("artifacts")) {
			if path, ok := obj(artifact).Get("file_path").(string); ok {
				earlier = " The earlier image is still at " + path + "."
				break
			}
		}
		return "[screen capture trimmed — the screen may have changed since. Capture again if you need the current screen." + earlier + "]", "staleScreenCapture"
	case isFileSystem(identifier) && (api == "runCommand" || api == "getCommandOutput" || identifier == cloudSandbox && api == "executeCode") && length > commandKeepChars*2:
		return fmt.Sprintf("%s\n[... trimmed %d chars of old command output ...]\n%s", js.Head(content, commandKeepChars), length-commandKeepChars*2,
			js.Slice(content, length-commandKeepChars, length)), "oldCommandOutput"
	}
	return "", ""
}

func isCrawl(api string) bool {
	return api == "search" || api == "crawlSinglePage" || api == "crawlMultiPages"
}

func trimCalls(message object) *trimCandidate {
	candidate := &trimCandidate{isCall: true, rule: "staleToolCallArgs"}
	trim := func(items []any, replace func(object) object) []any {
		var next []any
		for i, item := range items {
			if changed := replace(obj(item)); changed != nil {
				if next == nil {
					next = slices.Clone(items)
				}
				next[i] = changed
			}
		}
		return next
	}
	candidate.tools = trim(list(message.Get("tools")), func(tool object) object {
		next, saved := trimArguments(tool.Get("identifier"), tool.Get("apiName"), tool.Get("arguments"))
		if next == nil {
			return nil
		}
		candidate.saved += saved
		return tool.With("arguments", next)
	})
	candidate.toolCalls = trim(list(message.Get("tool_calls")), func(call object) object {
		function := obj(call.Get("function"))
		identifier, api := splitToolName(js.AsString(function.Get("name")))
		next, saved := trimArguments(identifier, api, function.Get("arguments"))
		if next == nil {
			return nil
		}
		candidate.saved += saved
		return call.With("function", function.With("arguments", next))
	})
	if candidate.saved <= 0 {
		return nil
	}
	return candidate
}

func trimArguments(identifier, api, raw any) (any, int) {
	arguments := obj(parsedArguments(raw))
	if !isFileSystem(identifier) || arguments == nil {
		return nil, 0
	}
	next := arguments.Clone()
	path := func(keys ...string) string {
		for _, key := range keys {
			if path := js.AsString(next.Get(key)); path != "" {
				return path
			}
		}
		return ""
	}
	changed := false
	omit := func(key, what string) {
		if value := js.Units(js.AsString(next.Get(key))); value > toolCallArgMaxChars {
			next.Set(key, fmt.Sprintf("[omitted %d chars %s]", value, what))
			changed = true
		}
	}
	switch api {
	case "writeFile":
		what := "written"
		if path := path("path", "file_path"); path != "" {
			what += " to " + path
		}
		omit("content", what)
	case "editFile":
		what := "for editFile"
		if path := path("file_path", "path"); path != "" {
			what += " on " + path
		}
		for _, field := range []string{"old_string", "new_string", "search", "replace"} {
			omit(field, what)
		}
	case "executeCode":
		language := path("language")
		if language == "" {
			language = "script"
		}
		omit("code", "of "+language+" code")
	}
	if !changed {
		return nil, 0
	}
	serialized := string(js.Stringify(next))
	saved := charsOf(raw) - js.Units(serialized)
	if saved <= 0 {
		return nil, 0
	}
	if _, ok := isString(raw); ok {
		return serialized, saved
	}
	return next, saved
}

// budgetWeb keeps all web results of earlier turns within one token budget.
func (r *trimReplay) budgetWeb(boundary int, accepted []*trimCandidate) []*trimCandidate {
	for ; r.webScanned < boundary; r.webScanned++ {
		message := obj(r.messages[r.webScanned])
		content, ok := isString(message.Get("content"))
		plugin := obj(message.Get("plugin"))
		if role(message) != "tool" || js.Truthy(message.Get("pluginError")) || !ok || plugin.Get("identifier") != webBrowsing || !isCrawl(js.AsString(plugin.Get("apiName"))) {
			continue
		}
		tokens := tokenestimator.TextTokens(content)
		r.webTokens += tokens
		r.web.set(r.webScanned, webEntry{"body", tokens})
	}
	if boundary < 0 {
		return accepted
	}
	for _, candidate := range accepted {
		if candidate.rule == "staleCrawlResult" {
			tokens := tokenestimator.TextTokens(candidate.content)
			r.webTokens += tokens - r.web.values[candidate.index].tokens
			r.web.set(candidate.index, webEntry{"body", tokens})
		}
	}
	for _, stage := range []string{"body", "sources", "errors", "notice"} {
		for _, index := range slices.Clone(r.web.keys) {
			if r.webTokens <= webHistoryTokens {
				return accepted
			}
			entry := r.web.values[index]
			if entry.stage != stage {
				continue
			}
			original := js.AsString(obj(r.messages[index]).Get("content"))
			next := webTrimNotice
			after := func(stage string) string {
				if next == webTrimNotice {
					return "notice"
				}
				return stage
			}
			switch stage {
			case "body":
				next = webExcerpt(original, crawlKeepChars, false, webTrimNotice)
				if js.Units(next) >= js.Units(original) || tokenestimator.TextTokens(next) > webHistoryTokens-r.webTokens+entry.tokens {
					next = webExcerpt(original, 0, false, webTrimNotice)
					entry.stage = after("sources")
				}
			case "sources":
				next = webExcerpt(original, 0, true, webTrimNotice)
				entry.stage = after("errors")
			case "errors":
				entry.stage = "notice"
			case "notice":
				next = ""
			}
			tokens := tokenestimator.TextTokens(next)
			if tokens >= entry.tokens || js.Units(next) >= js.Units(original) {
				r.web.set(index, entry)
				continue
			}
			accepted = append(accepted, &trimCandidate{index: index, rule: "webHistoryBudget", content: next})
			r.webTokens += tokens - entry.tokens
			entry.tokens = tokens
			r.web.set(index, entry)
			if tokens == 0 {
				r.web.delete(index)
			}
		}
	}
	return accepted
}

var (
	webRoot       = regexp.MustCompile(`^<(searchResults|crawlResults)>`)
	webElement    = regexp.MustCompile(`<(item|page|error|guidance)\b([^<>]*)>([^<]*)`)
	webAttribute  = regexp.MustCompile(` (url|errorType|errorMessage)="([^"]*)"`)
	partialEntity = regexp.MustCompile(`&[a-z]*$`)
)

func xmlHead(s string, limit int) string {
	if limit <= 0 {
		return ""
	}
	if js.Units(s) <= limit {
		return s
	}
	return partialEntity.ReplaceAllLiteralString(sliceHead(s, limit-1), "") + "…"
}

// webExcerpt keeps the structure of a web result: each page with its address
// and, while the budget lasts, the start of its text.
func webExcerpt(content string, keep int, onlyErrors bool, notice string) string {
	root := ""
	if m := webRoot.FindStringSubmatch(content); m != nil {
		root = m[1]
	}
	if root == "" {
		if keep == 0 {
			return notice
		}
		return sliceHead(content, keep) + "\n" + notice
	}
	var lines []string
	for _, m := range webElement.FindAllStringSubmatch(content, -1) {
		tag, attributes := m[1], m[2]
		success := tag == "item" || tag == "page"
		if success && onlyErrors {
			continue
		}
		fields := ""
		for _, a := range webAttribute.FindAllStringSubmatch(attributes, -1) {
			value := a[2]
			if a[1] != "url" {
				value = xmlHead(value, 256)
			}
			fields += " " + a[1] + `="` + value + `"`
		}
		limit := 512
		if success {
			limit = keep
		}
		body := ""
		if !strings.HasSuffix(attributes, "/") {
			body = xmlHead(m[3], limit)
		}
		if success {
			keep -= js.Units(body)
		}
		if body != "" {
			lines = append(lines, "<"+tag+fields+">"+body+"</"+tag+">")
		} else {
			lines = append(lines, "<"+tag+fields+" />")
		}
	}
	if lines == nil {
		if keep == 0 {
			return notice
		}
		body, _, _ := strings.Cut(content[len(root)+2:], "<")
		lines = append(lines, xmlHead(body, keep))
	}
	return "<" + root + ">\n" + strings.Join(lines, "\n") + "\n" + notice + "\n</" + root + ">"
}
