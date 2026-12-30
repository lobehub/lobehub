package contextengine

import (
	"cmp"
	"fmt"
	"math"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/tokenestimator"
)

// documentsAt renders the agent documents placed at one position, "" without
// any.
func (e *engine) documentsAt(position string, messages []any) string {
	docs := e.documentsPlaced(position)
	if len(docs) == 0 {
		return ""
	}
	started := math.NaN()
	if at := lastIndexOfRole(messages, "user"); at >= 0 {
		started = toMillis(obj(messages[at]).Get("createdAt"))
	}
	return combineDocuments(docs, started, e.injectable)
}

// documentsPlaced are the documents of one position whose rules match, by
// priority.
func (e *engine) documentsPlaced(position string) []any {
	if !e.isAgentMode {
		return nil
	}
	docs := filter(e.params.documents, func(d object) bool {
		return d.Get("policyLoad") != "disabled" && or(d.Get("loadPosition"), "before-first-user") == position &&
			// The index leaves out rows itself, for it counts them.
			(d.Get("policyLoad") != "always" || e.injectable.allows(d.Get("id"))) && e.matchesLoadRules(obj(d.Get("loadRules")))
	})
	priority := func(item any) float64 {
		n, _ := number(first(obj(obj(item).Get("loadRules")).Get("priority"), 999.0))
		return n
	}
	slices.SortStableFunc(docs, func(a, b any) int { return cmp.Compare(priority(a), priority(b)) })
	return docs
}

func isProgressive(d object) bool { return first(d.Get("policyLoad"), "progressive") == "progressive" }

// injectable are the documents whose access was checked for this request, nil
// without replay. No other gets into the prompt.
type injectable map[string]bool

func (refs injectable) allows(id any) bool { return refs == nil || !js.Truthy(id) || refs[text(id)] }

func (e *engine) documentsMessage(content, id string) object {
	return e.injected(content, id, "system")
}

func (e *engine) documentsBeforeSystem(s *state) *state {
	if !e.hasDocumentsAt("before-system") {
		return s
	}
	content := e.documentsAt("before-system", s.messages)
	e.additions.system = append(e.additions.system, Part{Source: "AgentDocumentBeforeSystemInjector", Text: content})
	s = s.clone()
	s.messages = slices.Insert(s.messages, 0, any(e.documentsMessage(content, "agent-doc-before-system-")))
	return s
}

func (e *engine) documentsReplaceSystem(s *state) *state {
	if !e.hasDocumentsAt("system-replace") {
		return s
	}
	content := e.documentsAt("system-replace", s.messages)
	e.additions.system = append(e.additions.system, Part{Source: "AgentDocumentSystemReplaceInjector", Text: content})
	s = s.clone()
	message := e.documentsMessage(content, "agent-doc-system-replace-")
	if at := indexOfRole(s.messages, "system"); at >= 0 {
		s.messages[at] = message
	} else {
		s.messages = slices.Insert(s.messages, 0, any(message))
	}
	s.metadata.Set("agentDocumentSystemReplace", js.Obj("replaced", true))
	return s
}

func (e *engine) documentsInMessages(s *state) *state {
	afterUser, atEnd := e.hasDocumentsAt("after-first-user"), e.hasDocumentsAt("context-end")
	if !afterUser && !atEnd {
		return s
	}
	s = s.clone()
	if at := indexOfRole(s.messages, "user"); afterUser && at >= 0 {
		content := e.documentsAt("after-first-user", s.messages)
		s.messages = slices.Insert(s.messages, at+1, any(e.documentsMessage(content, "agent-doc-after-user-")))
	}
	if atEnd {
		s.messages = append(s.messages, e.documentsMessage(e.documentsAt("context-end", s.messages), "agent-doc-context-end-"))
	}
	return s
}

func (e *engine) hasDocumentsAt(position string) bool { return len(e.documentsPlaced(position)) > 0 }

func (e *engine) matchesLoadRules(rules object) bool {
	switch rules.Get("rule") {
	case "by-keywords":
		message := js.ToLower(e.currentUserMessage)
		keywords := []string{}
		for _, item := range list(rules.Get("keywords")) {
			if keyword := js.ToLower(js.AsString(item)); keyword != "" {
				keywords = append(keywords, keyword)
			}
		}
		if message == "" || len(keywords) == 0 {
			return false
		}
		missing := func(keyword string) bool { return !strings.Contains(message, keyword) }
		if rules.Get("keywordMatchMode") == "all" {
			return !slices.ContainsFunc(keywords, missing)
		}
		return slices.ContainsFunc(keywords, func(keyword string) bool { return !missing(keyword) })
	case "by-regexp":
		return loadRuleMatches(js.AsString(rules.Get("regexp")), e.currentUserMessage)
	case "by-time-range":
		span := obj(rules.Get("timeRange"))
		from, to := math.Inf(-1), math.Inf(1)
		if js.Truthy(span.Get("from")) {
			from = js.ParseDate(js.AsString(span.Get("from")))
		}
		if js.Truthy(span.Get("to")) {
			to = js.ParseDate(js.AsString(span.Get("to")))
		}
		return e.now >= from && e.now <= to
	}
	return true
}

func formatDocument(d object) string {
	content := text(or(d.Get("content"), ""))
	if limit, _ := number(obj(d.Get("loadRules")).Get("maxTokens")); limit > 0 && float64(tokenestimator.TextTokens(content)) > limit {
		content = tokenestimator.HeadTokens(content, limit) + "\n...[truncated]"
	}
	if d.Get("policyLoadFormat") != "file" {
		return content
	}
	tag := "<agent_document"
	for _, key := range []string{"id", "filename", "title"} {
		if js.Truthy(d.Get(key)) {
			tag += fmt.Sprintf(` %s="%s"`, key, escapeXMLAttr(d.Get(key)))
		}
	}
	return tag + ">\n" + content + "\n</agent_document>"
}

func documentLength(d object) float64 {
	if n, ok := number(d.Get("contentCharCount")); ok {
		return n
	}
	return float64(js.Units(js.AsString(d.Get("content"))))
}

func formatSize(length float64) string {
	switch {
	case length == 0:
		return "empty"
	case length < 1000:
		return text(length)
	case length < 10_000:
		return js.Fixed(length/1000, 1) + "k"
	case length < 1_000_000:
		return text(js.Round(length/1000)) + "k"
	}
	return js.Fixed(length/1_000_000, 1) + "M"
}

func dayOrDash(value any) string {
	if js.Truthy(value) {
		if day := dateOnly(value); day != "" {
			return day
		}
	}
	return "—"
}

const newSinceUserMessage = "(new since last user message)"

func isNewSince(d object, started float64) bool {
	created := d.Get("createdAt")
	return !js.IsUndefined(created) && toMillis(created) >= started
}

func shortTitle(title string) string {
	if js.Units(title) > 60 {
		return js.Head(title, 59) + "…"
	}
	return title
}

// table pads every column but the last.
func table(rows [][]string, widths ...int) string {
	columns := len(rows[0]) - 1
	width := make([]int, columns)
	copy(width, widths)
	for _, row := range rows {
		for i := range columns {
			width[i] = max(width[i], js.Units(row[i]))
		}
	}
	lines := make([]string, len(rows))
	for i, row := range rows {
		cells := slices.Clone(row)
		for c := range columns {
			cells[c] = js.PadEnd(row[c], width[c])
		}
		lines[i] = strings.Join(cells, "  ")
	}
	return strings.Join(lines, "\n")
}

func updatedAt(d object) float64 {
	if js.Truthy(d.Get("updatedAt")) {
		return toMillis(d.Get("updatedAt"))
	}
	return 0
}

type folder struct {
	id, title string
	kind      any
	docs      []any
	updated   float64
}

// What one request lists. Older documents are found by searching.
const (
	mostIndexRows    = 100
	mostIndexFolders = 50
	mostChanges      = 50
)

// partitionFolders returns the documents to list one by one and the folders, the
// latest first.
func partitionFolders(docs []any) (flat []any, folders []*folder) {
	byParent := map[string]*folder{}
	var groups []*folder
	for _, item := range docs {
		d := obj(item)
		if !js.Truthy(d.Get("parentId")) || !js.Truthy(d.Get("folderTitle")) {
			flat = append(flat, item)
			continue
		}
		id := text(d.Get("parentId"))
		if byParent[id] == nil {
			byParent[id] = &folder{id: id, title: text(d.Get("folderTitle")), kind: first(d.Get("parentKind"), "folder")}
			groups = append(groups, byParent[id])
		}
		byParent[id].docs = append(byParent[id].docs, item)
		if at := updatedAt(d); at > byParent[id].updated {
			byParent[id].updated = at
		}
	}
	for _, group := range groups {
		if len(group.docs) >= 2 {
			folders = append(folders, group)
		} else {
			flat = append(flat, group.docs...)
		}
	}
	slices.SortStableFunc(flat, func(a, b any) int {
		if left, right := updatedAt(obj(a)), updatedAt(obj(b)); left > right {
			return -1
		} else if left < right {
			return 1
		}
		return 0
	})
	slices.SortStableFunc(folders, func(a, b *folder) int { return cmp.Compare(b.updated, a.updated) })
	return flat, folders
}

// indexRows is what the index lists of the documents, and how many it does not.
type indexRows struct {
	own, flat                   []any
	folders                     []*folder
	omittedDocs, omittedFolders int
}

func selectIndexRows(indexed []any, refs injectable) indexRows {
	own := filter(indexed, func(d object) bool { return d.Get("sourceType") != "web" })
	all, groups := partitionFolders(own)
	flat := filter(all, func(d object) bool { return refs.allows(d.Get("id")) })
	folders := slices.DeleteFunc(slices.Clone(groups), func(f *folder) bool { return f.kind != "folder" && !refs.allows(f.id) })
	flat, folders = flat[:min(len(flat), mostIndexRows)], folders[:min(len(folders), mostIndexFolders)]
	return indexRows{own, flat, folders, len(all) - len(flat), len(groups) - len(folders)}
}

func indexTable(docs []any, started float64) string {
	rows := [][]string{{"TITLE", "ID", "SIZE", "UPDATED"}}
	for _, item := range docs {
		d := obj(item)
		title := shortTitle(text(or(d.Get("title"), d.Get("filename"), "(untitled)")))
		if isNewSince(d, started) {
			title += " " + newSinceUserMessage
		}
		rows = append(rows, []string{title, text(first(d.Get("id"), "")), formatSize(documentLength(d)), dayOrDash(d.Get("updatedAt"))})
	}
	return table(rows)
}

func folderTable(folders []*folder, started float64) string {
	rows := make([][]string, len(folders))
	for i, f := range folders {
		smallest, largest, fresh := math.Inf(1), 0.0, 0
		for _, item := range f.docs {
			d := obj(item)
			length := documentLength(d)
			largest = max(largest, length)
			if length > 0 {
				smallest = min(smallest, length)
			}
			if isNewSince(d, started) {
				fresh++
			}
		}
		summary := fmt.Sprintf("%d docs", len(f.docs))
		if largest > 0 {
			low, high := formatSize(smallest), formatSize(largest)
			if low == high {
				summary += ", " + high
			} else {
				summary += ", " + low + "–" + high
			}
		}
		if fresh > 0 {
			summary += fmt.Sprintf(" (%d new since last user message)", fresh)
		}
		icon, day := "📁", "—"
		if f.kind == "document" {
			icon = "📄"
		}
		if f.updated > 0 {
			day = isoDay(f.updated)
		}
		rows[i] = []string{icon + " " + shortTitle(f.title), f.id, summary, day}
	}
	return table(rows)
}

func combineDocuments(docs []any, started float64, refs injectable) string {
	var parts []string
	if full := filter(docs, func(d object) bool { return d.Get("policyLoad") == "always" }); len(full) > 0 {
		parts = append(parts, mapText(full, "\n\n", formatDocument))
	}
	indexed := filter(docs, isProgressive)
	if len(indexed) == 0 {
		return strings.Join(parts, "\n\n")
	}
	rows := selectIndexRows(indexed, refs)
	own, flat, folders := rows.own, rows.flat, rows.folders
	var omitted []string
	if rows.omittedDocs > 0 {
		omitted = append(omitted, fmt.Sprintf("%d older docs", rows.omittedDocs))
	}
	if rows.omittedFolders > 0 {
		omitted = append(omitted, fmt.Sprintf("%d older groups", rows.omittedFolders))
	}
	lines := []string{"User-created docs, when present, are listed below — use readDocument(id) for full content."}
	if len(indexed) > len(own) {
		lines = append(lines, "Web-crawled docs are available but omitted here — call listDocuments(sourceType='web') to discover them.")
	}
	if slices.ContainsFunc(own, func(d any) bool { return isNewSince(obj(d), started) }) {
		lines = append(lines, fmt.Sprintf("Docs marked %s (or counted that way in a folder row) were created after the user's latest message — by you or elsewhere (another topic, or the user). A marked doc you created was new; creating it did not overwrite an existing doc.", newSinceUserMessage))
	}
	plain := 0
	for _, f := range folders {
		if f.kind == "folder" {
			plain++
		}
	}
	plural := func(count int) string {
		if count == 1 {
			return ""
		}
		return "s"
	}
	if plain > 0 {
		lines = append(lines, fmt.Sprintf("%d folder%s collapsed (📁) — call listDocuments(parentId=<id>) to list a folder's docs.", plain, plural(plain)))
	}
	if parents := len(folders) - plain; parents > 0 {
		lines = append(lines, fmt.Sprintf("%d document%s with nested docs collapsed (📄, e.g. a workflow and its run records) — the parent itself is listed by title; call listDocuments(parentId=<id>) to list what is nested under it.", parents, plural(parents)))
	}
	if len(omitted) > 0 {
		lines = append(lines, fmt.Sprintf("Only the most recently updated are listed; %s are not. Find them with listDocuments(titleContains=…) before saying a doc does not exist.", strings.Join(omitted, " and ")))
	}
	index := strings.Join(lines, "\n")
	if len(flat) > 0 {
		index += "\n\n" + indexTable(flat, started)
	}
	if len(folders) > 0 {
		index += "\n\n" + folderTable(folders, started)
	}
	return strings.Join(append(parts, "<agent_documents_index>\n"+index+"\n</agent_documents_index>"), "\n\n")
}

func documentChanges(changes []any) string {
	head := "Agent documents changed since <agent_documents_index> was listed. The index is not refreshed; for these documents this table is current"
	kind := func(kind string) bool {
		return find(changes, func(c object) bool { return c.Get("kind") == kind }) != nil
	}
	if kind("deleted") {
		head += ", and deleted ones no longer exist — do not read them."
	} else {
		head += "."
	}
	if kind("edited") {
		head += " Content read earlier from an edited document is outdated; read it again before using it."
	}
	if omitted := len(changes) - mostChanges; omitted > 0 {
		head += fmt.Sprintf(" %d more changed and are not listed here; call listDocuments for the current list.", omitted)
		changes = listedChanges(changes)
	}
	rows := [][]string{{"CHANGE", "TITLE", "ID", "SIZE", "UPDATED"}}
	for _, item := range changes {
		c := obj(item)
		size, updated := "—", "—"
		if c.Get("kind") != "deleted" {
			if length, ok := number(c.Get("contentCharCount")); ok {
				size = formatSize(length)
			}
			if at, ok := isString(c.Get("updatedAt")); ok {
				updated = js.Head(at, 10)
			}
		}
		title := text(c.Get("title"))
		if js.Truthy(c.Get("folderTitle")) {
			title += " (in " + text(c.Get("folderTitle")) + ")"
		}
		rows = append(rows, []string{text(c.Get("kind")), title, text(c.Get("id")), size, updated})
	}
	return head + "\n\n" + table(rows)
}
