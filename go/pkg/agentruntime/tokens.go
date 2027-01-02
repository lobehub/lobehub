package agentruntime

import (
	"cmp"
	"math"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/tokenestimator"
)

// drift makes up for what the estimate misses against the providers' counts.
const drift = 1.25

func adjusted(tokens float64) float64 { return math.Ceil(tokens * drift) }

func tokensOf(value any) float64 {
	if js.Nullish(value) {
		return 0
	}
	if s, ok := value.(string); ok {
		return float64(tokenestimator.TextTokens(s))
	}
	return float64(tokenestimator.TextTokens(string(js.Stringify(value))))
}

const (
	inContent = iota
	inFiles
	inReasoning
	inSignatures
	inCallIDs
	inCalls
	inDefinitions
)

var sourceNames = [...]string{"content", "fileContext", "reasoning", "thoughtSignature", "toolCallId", "toolCalls", "toolDefinition"}

// tokenCount is a number of tokens by where they come from.
type tokenCount [len(sourceNames)]float64

func (c *tokenCount) add(other tokenCount) {
	for i, n := range other {
		c[i] += n
	}
}

func (c *tokenCount) total() float64 {
	sum := 0.0
	for _, n := range c {
		sum += n
	}
	return sum
}

func (c *tokenCount) results(tools any) {
	for _, tool := range array(tools) {
		if result := get(tool, "result"); js.Truthy(result) {
			c[inContent] += tokensOf(get(result, "content"))
			c[inCallIDs] += tokensOf(get(tool, "id"))
		}
	}
}

func (c *tokenCount) reasoning(value any) {
	if _, ok := value.(string); !ok {
		value = get(value, "content")
	}
	c[inReasoning] += tokensOf(value)
}

// reply counts what one model call wrote, by the provider's own number if the
// message has it.
func (c *tokenCount) reply(message any) {
	recorded, _ := coalesce(get(message, "usage", "totalOutputTokens"), get(message, "metadata", "usage", "totalOutputTokens")).(float64)
	if recorded > 0 {
		c[inContent] += recorded
		return
	}
	c[inContent] += tokensOf(get(message, "content"))
	for _, tool := range array(get(message, "tools")) {
		for _, key := range []string{"id", "apiName", "arguments", "type"} {
			c[inCalls] += tokensOf(get(tool, key))
		}
		c[inSignatures] += tokensOf(get(tool, "thoughtSignature"))
	}
	c.reasoning(get(message, "reasoning"))
}

const taskTemplate = "[Task Result from {{agentName}}]\n\n**Task Instruction:**\n{{instruction}}\n\n**Task Result:**\n{{content}}"

// or is `a || b || ...`.
func or(values ...any) any {
	for _, value := range values[:len(values)-1] {
		if js.Truthy(value) {
			return value
		}
	}
	return values[len(values)-1]
}

// task counts the result of a sub-agent in the text the model gets for it.
func (c *tokenCount) task(task any) {
	content := get(task, "content")
	if instruction := get(task, "metadata", "instruction"); js.Truthy(instruction) {
		name := or(get(task, "agentName"), get(task, "meta", "avatar"), "Sub Agent")
		filled := js.ReplaceAll(taskTemplate, "{{agentName}}", js.String(name))
		filled = js.ReplaceAll(filled, "{{instruction}}", js.String(instruction))
		content = js.ReplaceAll(filled, "{{content}}", js.String(or(content, "")))
	}
	c[inContent] += tokensOf(content)
	c.reasoning(get(task, "reasoning"))
}

func (c *tokenCount) group(message any) bool {
	role, children := get(message, "role"), array(get(message, "children"))
	if role != "assistantGroup" && role != "supervisor" || len(children) == 0 {
		return false
	}
	for _, child := range children {
		c.reply(child)
		c.results(get(child, "tools"))
	}
	return true
}

func countMessage(message any, previews []string) (c tokenCount) {
	role := get(message, "role")
	if c.group(message) {
		return
	}
	if tasks := array(get(message, "tasks")); (role == "tasks" || role == "groupTasks") && len(tasks) > 0 {
		for _, task := range tasks {
			c.task(task)
		}
		return
	}
	if members := array(get(message, "members")); role == "agentCouncil" && len(members) > 0 {
		for _, member := range members {
			if !c.group(member) {
				c.reply(member)
				c.results(get(member, "tools"))
			}
		}
		return
	}
	switch role {
	case "task":
		c.task(message)
		return
	case "assistant":
		c.reply(message)
	default:
		c[inContent] = tokensOf(get(message, "content"))
		if role == "user" {
			c[inFiles] = tokensOf(attachmentText(message, previews))
		}
		c.reasoning(get(message, "reasoning"))
	}
	c.results(get(message, "tools"))
	if id := get(message, "tool_call_id"); js.Truthy(id) {
		c[inCallIDs] += tokensOf(id)
	}
	return
}

func countMessages(messages []any, previews []string) []tokenCount {
	counts := make([]tokenCount, len(messages))
	for i, message := range messages {
		counts[i] = countMessage(message, previews)
	}
	return counts
}

func countAll(messages, tools []any, previews []string) (sum tokenCount) {
	for _, count := range countMessages(messages, previews) {
		sum.add(count)
	}
	for _, tool := range tools {
		sum[inDefinitions] += tokensOf(tool)
	}
	return sum
}

// splitFiles takes the attachment blocks out of the text of a user message.
func splitFiles(content string) (files, rest string) {
	const open, end = "<files_info>", "</files_info>"
	for {
		start := strings.Index(content, open)
		if start < 0 {
			break
		}
		length := strings.Index(content[start+len(open):], end)
		if length < 0 {
			break
		}
		stop := start + len(open) + length + len(end)
		rest, files, content = rest+content[:start], files+content[start:stop], content[stop:]
	}
	return files, rest + content
}

func plainText(content any) string {
	if js.Nullish(content) {
		return ""
	}
	if s, ok := content.(string); ok {
		return s
	}
	parts, ok := js.AsArray(content)
	if !ok {
		return string(js.Stringify(content))
	}
	var texts []string
	for _, part := range parts {
		if s := js.AsString(get(part, "text")); get(part, "type") == "text" && s != "" {
			texts = append(texts, s)
		}
	}
	return strings.Join(texts, "\n")
}

// RequestTokens estimates one request to a model, in Chat Completions form: the
// `contextAccounting` stored with a reply, and the size compression goes by.
func RequestTokens(messages, tools []any) *js.Object {
	var system, sum tokenCount
	media := js.Obj("audio", 0.0, "image", 0.0, "video", 0.0)
	for _, message := range messages {
		for _, part := range array(get(message, "content")) {
			if kind, ok := strings.CutSuffix(js.AsString(get(part, "type")), "_url"); ok && media.Has(kind) {
				media.Set(kind, media.Get(kind).(float64)+1)
			}
		}
		content := plainText(get(message, "content"))
		if get(message, "role") == "user" {
			var files string
			files, content = splitFiles(content)
			sum[inFiles] += tokensOf(files)
		}
		reasoning := get(message, "reasoning")
		if !js.Truthy(reasoning) {
			reasoning = get(message, "reasoning_content")
		}
		var calls []any
		for _, call := range array(get(message, "tool_calls")) {
			calls = append(calls, js.Obj("id", get(call, "id"), "apiName", nameOf(call), "arguments", get(call, "function", "arguments"),
				"type", get(call, "type"), "thoughtSignature", get(call, "thoughtSignature")))
		}
		count := countMessage(js.Obj("role", get(message, "role"), "content", content, "reasoning", reasoning,
			"tools", calls, "tool_call_id", get(message, "tool_call_id")), nil)
		if get(message, "role") == "system" {
			system.add(count)
		} else {
			sum.add(count)
		}
		sum[inSignatures] += tokensOf(get(reasoning, "signature"))
	}
	sum.add(countAll(nil, tools, nil))
	bySource := js.Obj()
	for i, name := range sourceNames {
		bySource.Set(name, sum[i])
	}
	return js.Obj("bySource", bySource, "estimator", "tokenx", "media", media, "messageCount", float64(len(messages)),
		"system", system.total(), "total", system.total()+sum.total())
}

func latestUser(messages []any) int {
	for i, message := range slices.Backward(messages) {
		if get(message, "role") == "user" {
			return i
		}
	}
	return -1
}

// Part is what one source adds to a section of a request, in tokens.
type Part struct {
	ID       string
	Tokens   float64
	Children []Part
}

// Source is a text of a request and who wrote it. Items are what it holds,
// where the writer says.
type Source struct {
	ID    string
	Text  string
	Items []Source
}

// ToolParts are the tool definitions of a request by the tool they belong to,
// largest first. A hashed name that no longer says its tool keeps its own name.
func ToolParts(tools []any) []Part {
	var parts []Part
	for _, tool := range tools {
		name := js.AsString(get(tool, "function", "name"))
		if name == "" {
			name = js.AsString(get(tool, "name"))
		}
		id, _, _ := strings.Cut(name, nameSeparator)
		if id == "" {
			id = "other"
		}
		parts = addPart(parts, id, tokensOf(tool), nil)
	}
	return sortParts(parts)
}

// SourceParts split a section of total tokens by who wrote it, largest first.
// What the sources do not explain, such as separators or text no source
// claims, goes to rest. When later stages replaced what a source wrote, the
// parts no longer add up and none are returned.
func SourceParts(sources []Source, total float64, rest string) []Part {
	var parts []Part
	sum := 0.0
	for _, source := range sources {
		n := tokensOf(source.Text)
		sum += n
		parts = addPart(parts, source.ID, n, SourceParts(source.Items, n, "other"))
	}
	if len(parts) == 0 || sum > total {
		return nil
	}
	if r := total - sum; r > 0 {
		parts = addPart(parts, rest, r, nil)
	}
	return sortParts(parts)
}

func addPart(parts []Part, id string, tokens float64, children []Part) []Part {
	if i := slices.IndexFunc(parts, func(p Part) bool { return p.ID == id }); i >= 0 {
		parts[i].Tokens += tokens
		// Two texts of one source cannot share one split of their items.
		parts[i].Children = nil
		return parts
	}
	return append(parts, Part{ID: id, Tokens: tokens, Children: children})
}

func sortParts(parts []Part) []Part {
	slices.SortStableFunc(parts, func(a, b Part) int { return cmp.Compare(b.Tokens, a.Tokens) })
	return parts
}
