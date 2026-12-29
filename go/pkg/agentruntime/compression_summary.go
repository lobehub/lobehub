package agentruntime

import (
	_ "embed"
	"slices"
	"strings"
	"sync"

	"github.com/lobehub/lobehub/go/pkg/js"
)

//go:embed compression.json
var compressionJSON string

var compressionTexts = sync.OnceValue(func() *js.Object {
	texts, err := js.Parse(compressionJSON)
	if err != nil {
		panic(err)
	}
	return js.AsObject(texts)
})

func compressionText(key string) string { return js.AsString(compressionTexts().Get(key)) }

// EmptySummaryText is the error of a summary without text; the next attempt
// follows it like any other failure.
const EmptySummaryText = "Context compression returned an empty summary"

// SummaryPlan is how a compression splits the conversation.
type SummaryPlan struct {
	// MessageIDs and SourceGroupIDs are the rows and older summaries that the
	// new summary replaces.
	MessageIDs, SourceGroupIDs []any
	// Kept are the latest rows, which stay word for word.
	Kept []any
	// User is the latest user message, which stays as well, or nil.
	User *js.Object
	// ParentID is the message the next reply hangs on.
	ParentID any
}

var nestedMessages = []string{"children", "members", "tasks", "compressedMessages", "pinnedMessages", "messages", "tools", "result"}

func collectIDs(value any, ids map[any]bool) {
	for _, item := range array(value) {
		collectIDs(item, ids)
	}
	if id, ok := get(value, "id").(string); ok {
		ids[id] = true
	}
	for _, key := range nestedMessages {
		if nested := get(value, key); isObjectLike(nested) {
			collectIDs(nested, ids)
		}
	}
}

// PlanSummary splits a conversation for a compression. Messages is what the
// request was made from, rows the stored conversation, threadID nil outside a
// thread, and keep the KeepRecentTokens. It returns nil when nothing can be
// replaced; the run then goes on as it was.
func PlanSummary(messages, rows []any, threadID any, keep float64) *SummaryPlan {
	if len(messages) == 0 {
		return nil
	}
	plan := &SummaryPlan{}
	if at := latestUser(messages); at >= 0 && len(messages) > 1 {
		plan.User = js.AsObject(messages[at])
	}
	visible := map[any]bool{}
	collectIDs(messages, visible)
	var history []any
	var reply, endOfGroups any
	for _, row := range rows {
		id, thread := get(row, "id"), get(row, "threadId")
		isGroup, inThread := get(row, "role") == "compressedGroup", coalesce(thread, nil) == coalesce(threadID, nil)
		isShown := visible[id] || get(row, "role") == "tool" && visible[get(row, "parentId")]
		if !isShown || !isGroup && !js.IsUndefined(thread) && !inThread {
			continue
		}
		if get(row, "role") == "assistant" {
			reply = id
		}
		if !isGroup && js.Truthy(id) {
			history = append(history, row)
		}
		if isGroup && js.Truthy(id) && !js.IsUndefined(thread) && inThread {
			plan.SourceGroupIDs = append(plan.SourceGroupIDs, id)
			endOfGroups = get(row, "lastMessageId")
		}
	}
	plan.ParentID = coalesce(reply, endOfGroups)
	cut := cutHistory(history, keep)
	plan.Kept = history[cut:]
	for _, row := range history[:cut] {
		if id := get(row, "id"); plan.User == nil || id != plan.User.Get("id") {
			plan.MessageIDs = append(plan.MessageIDs, id)
		}
	}
	if len(plan.MessageIDs) == 0 && len(plan.SourceGroupIDs) == 0 {
		return nil
	}
	return plan
}

// userIsKept reports whether the latest user message is one of the kept rows.
func (p *SummaryPlan) userIsKept() bool {
	return p.User != nil && find(p.Kept, "id", p.User.Get("id")) != nil
}

// Request is the request that rewrites history as a summary from scratch.
// Messages are the rows to replace, existing the text of the summaries that the
// new one replaces, or empty.
func (p *SummaryPlan) Request(messages []any, existing string) []any {
	parts, instruction := []string{}, "first"
	if !isBlank(existing) {
		parts, instruction = append(parts, "<existing_summary>\n"+existing+"\n</existing_summary>"), "update"
	}
	parts = append(parts, transcript(messages), compressionText(instruction))
	if len(p.Kept) > 0 || p.User != nil {
		parts = append(parts, compressionText("kept"))
	}
	parts = append(parts, "Output only the snapshot, in the format and language the instructions specify.")
	return []any{
		js.Obj("content", compressionText("system"), "role", "system"),
		js.Obj("content", strings.Join(parts, "\n\n"), "role", "user"),
	}
}

// Instruction is the user message that asks for a summary on top of the
// request the provider has cached.
func (p *SummaryPlan) Instruction() string {
	system := strings.Replace(compressionText("system"), compressionText("opening"),
		"Write the context snapshot of the conversation above between the user and the AI assistant (you).", 1)
	system = strings.Replace(system, compressionText("tags"), "", 1)
	notes := ""
	if p.User != nil && !p.userIsKept() {
		notes = "\nThe latest user message will be repeated verbatim after your snapshot, so record it only briefly as the active request.\n"
	}
	return "[Context compression] Stop working on the task for this turn. Do NOT call any tools and do NOT continue the task. Your entire reply must be a context snapshot of the conversation above, which will replace that history in a new context window.\n\n" +
		system + "\n" + notes + p.keptNote() + "\nOutput only the snapshot, in the format and language the instructions specify."
}

func (p *SummaryPlan) keptNote() string {
	if len(p.Kept) == 0 {
		return ""
	}
	first, count := p.Kept[0], js.String(float64(len(p.Kept)))
	var names []string
	for _, tool := range array(get(first, "tools")) {
		if name := js.AsString(get(tool, "apiName")); name != "" {
			names = append(names, "`"+name+"`")
		}
	}
	anchor := ""
	if quote := excerpt(js.AsString(get(first, "content"))); quote != "" {
		anchor = "containing " + string(js.Stringify(quote))
	} else if len(names) > 0 {
		anchor = "calling " + strings.Join(names, ", ")
	}
	subject := "The last " + count + " messages above"
	if anchor != "" {
		subject = text("Everything from the ", get(first, "role"), " message ", anchor, " onward (roughly the last ", count, " messages above)")
	}
	return "\n" + subject + " will also be kept verbatim after your snapshot, so record that part only briefly and focus on everything before it.\n"
}

func excerpt(content string) string {
	const limit = 60
	content = js.Trim(js.CollapseSpaces(content, " "))
	points, units := 0, 0
	for point := range js.CodePoints(content) {
		if points++; points > limit {
			return js.Head(content, units) + "…"
		}
		if units++; point > 0xFFFF {
			units++
		}
	}
	return content
}

// Messages is the conversation after the summary was stored: the stored
// messages, with what stays word for word added if it is missing and the
// summary in front of it. The files that a Discoveries has shown are to be
// forgotten with it, as the summary may have replaced them.
func (p *SummaryPlan) Messages(stored []any, groupID string) []any {
	messages := slices.Clone(stored)
	stays := slices.Clone(p.Kept)
	for i, row := range stays {
		if p.User != nil && get(row, "id") == p.User.Get("id") {
			stays[i] = p.User
		}
	}
	if p.User != nil && !p.userIsKept() {
		stays = slices.Insert(stays, 0, any(p.User))
	}
	for _, message := range stays {
		if id := get(message, "id"); !js.Truthy(id) || find(messages, "id", id) == nil {
			messages = append(messages, message)
		}
	}
	summary := slices.IndexFunc(messages, func(message any) bool { return get(message, "id") == groupID })
	kept := slices.IndexFunc(messages, func(message any) bool { return find(p.Kept, "id", get(message, "id")) != nil })
	if kept >= 0 && summary > kept {
		group := messages[summary]
		messages = slices.Insert(slices.Delete(messages, summary, summary+1), kept, group)
	}
	return messages
}

// Attempt is one way to write a summary.
type Attempt struct {
	Strategy string
	Model    Model
}

// SummaryAttempts lists the ways to write a summary in the order to try them:
// ask the model of the run on top of the cached request, let the cheap model
// rewrite the history, and let the model of the run do that. ToolChoice is the
// one of the run; when it forces a call the model could not answer with text.
func SummaryAttempts(choice Compression, model, summarizer Model, toolChoice any) []Attempt {
	var attempts []Attempt
	if choice.Cache.Warm && toolChoice != "required" && !isObjectLike(toolChoice) {
		attempts = append(attempts, Attempt{"warm_prefix", model})
	}
	if summarizer != (Model{}) && summarizer != model {
		attempts = append(attempts, Attempt{"cold_cheap_model", summarizer})
	}
	if !choice.CheapOnly {
		attempts = append(attempts, Attempt{"cold_main_model", model})
	}
	return attempts
}

// Limits on what a summary is written from, in characters.
const (
	transcriptArguments = 1000
	transcriptResult    = 2000
	// transcriptRecent is the size of the newest results that are not cut.
	transcriptRecent = 80_000
)

func shorten(content string, limit int) string {
	size := js.Units(content)
	if size <= limit {
		return content
	}
	head := js.TrimHighSurrogate(js.Head(content, limit))
	return text(head, "\n[... ", float64(size-js.Units(head)), " more characters truncated]")
}

func dottedName(tool any) string {
	var parts []string
	for _, key := range []string{"identifier", "apiName"} {
		if name := js.AsString(get(tool, key)); name != "" {
			parts = append(parts, name)
		}
	}
	return js.String(or(strings.Join(parts, "."), "unknown"))
}

func resultText(message any) string {
	if content := js.AsString(get(message, "content")); content != "" {
		return content
	}
	failure := get(message, "pluginError")
	if !js.Truthy(failure) {
		return ""
	}
	if _, ok := failure.(string); ok {
		return js.String(failure)
	}
	return js.String(coalesce(get(failure, "message"), get(failure, "body", "message"), string(js.Stringify(failure))))
}

// transcript writes messages out for the model that summarizes them.
func transcript(messages []any) string {
	whole, budget := len(messages), transcriptRecent
	for i, message := range slices.Backward(messages) {
		if budget <= 0 {
			break
		}
		if get(message, "role") == "tool" {
			whole = i
			budget -= js.Units(resultText(message))
		}
	}
	lines := []string{"<chat_history>"}
	for i, message := range messages {
		switch role := get(message, "role"); role {
		case "assistant":
			if content := get(message, "content"); js.Truthy(content) {
				lines = append(lines, text("<assistant>", content, "</assistant>"))
			}
			for _, tool := range array(get(message, "tools")) {
				arguments := js.String(coalesce(get(tool, "arguments"), ""))
				lines = append(lines, text("<tool_call name=\"", dottedName(tool), "\">", shorten(arguments, transcriptArguments), "</tool_call>"))
			}
		case "tool":
			content, status := resultText(message), ""
			if i < whole {
				content = shorten(content, transcriptResult)
			}
			if js.Truthy(get(message, "pluginError")) {
				status = " status=\"error\""
			}
			lines = append(lines, text("<tool_result name=\"", dottedName(get(message, "plugin")), "\"", status, ">", content, "</tool_result>"))
		default:
			lines = append(lines, text("<", role, ">", get(message, "content"), "</", role, ">"))
		}
	}
	if len(lines) == 1 {
		lines = append(lines, "")
	}
	return strings.Join(append(lines, "</chat_history>"), "\n")
}
