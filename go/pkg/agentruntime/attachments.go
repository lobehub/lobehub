package agentruntime

import (
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/tokenestimator"
)

const (
	inlineFileLimit = 100_000
	previewLimit    = 4000
)

func isOversizedFile(content string, original any) bool {
	size := js.Units(content)
	full, _ := original.(float64)
	return size > inlineFileLimit || full > float64(size)
}

// previewFile is a file's text cut to its head, with the attributes of its tag.
func previewFile(content string, original any) (attributes, body string) {
	w := cutWindow(content, previewLimit)
	full, _ := original.(float64)
	notice := w.notice()
	truncated := w.endLine < w.totalLines || w.cut >= 0
	attributes = text(" lines=\"1-", float64(w.endLine), "\" total_lines=\"", float64(w.totalLines), "\" total_chars=\"", float64(w.totalChars), "\"")
	if full > float64(w.totalChars) {
		attributes += text(" truncated=\"true\" original_chars=\"", full, "\"")
		if notice != "" {
			notice += "\n"
		}
		notice += text("[The stored text is incomplete: only the first ", float64(w.totalChars), " of the original ", full,
			" characters were kept, ending at line ", float64(w.totalLines), ". Paging cannot go past that point. If the task needs the rest (for example aggregating a whole table), process the original file in a code sandbox or at its local path when available.]")
	} else {
		attributes += text(" truncated=\"", truncated, "\"")
	}
	body = w.content + "\n[This is a preview, not the complete file, and no tool to read the rest is available here. Answer from the preview, and tell the user when the answer depends on the omitted part.]"
	if notice != "" {
		body += "\n" + notice
	}
	return attributes, body
}

// messageRef is the short name the model knows a message by.
func messageRef(id string) string {
	hash := uint32(2166136261)
	for point := range js.CodePoints(id) {
		if point > 0xFFFF {
			point = 0xD7C0 + point>>10 // only the first half of a surrogate pair counts
		}
		hash = (hash ^ uint32(point)) * 16777619
	}
	name := strconv.FormatUint(uint64(hash), 36)
	return "msg_" + name[:min(len(name), 6)] + "."
}

// attachmentText is the block the attachments of a user message add to it,
// without links: they are left out of the estimate.
func attachmentText(message any, previews []string) string {
	prefix := ""
	if id := js.AsString(get(message, "id")); id != "" {
		prefix = messageRef(id)
	}
	var sections []string
	media := func(kind string) {
		items := array(get(message, kind+"List"))
		if len(items) == 0 {
			return
		}
		var b strings.Builder
		for i, item := range items {
			b.WriteString(text("\n<", kind, " ref=\"", prefix, kind, "_", float64(i+1), "\" name=\"", get(item, "alt"), "\"></", kind, ">"))
		}
		sections = append(sections, text("<", kind, "s>\n<", kind, "s_docstring>here are user upload ", kind, "s you can refer to</", kind, "s_docstring>", b.String(), "\n</", kind, "s>"))
	}
	media("image")
	if files := array(get(message, "fileList")); len(files) > 0 {
		var b strings.Builder
		for _, file := range files {
			attributes, body := "", js.AsString(get(file, "content"))
			if original := get(file, "originalCharCount"); isOversizedFile(body, original) || slices.Contains(previews, js.String(get(file, "id"))) {
				attributes, body = previewFile(body, original)
			}
			b.WriteString(text("\n<file id=\"", get(file, "id"), "\" name=\"", get(file, "name"), "\" type=\"", get(file, "fileType"), "\" size=\"", get(file, "size"), "\"", attributes, ">", body, "</file>"))
		}
		sections = append(sections, "<files>\n<files_docstring>here are user upload files you can refer to</files_docstring>"+b.String()+"\n</files>")
	}
	media("video")
	media("audio")
	if len(sections) == 0 {
		return ""
	}
	return `<!-- SYSTEM CONTEXT (NOT PART OF USER QUERY) -->
<context.instruction>following part contains context information injected by the system. Please follow these instructions:

1. Always prioritize handling user-visible content.
2. the context is only required when user's queries rely on it.
</context.instruction>
<files_info>
` + strings.Join(sections, "\n") + `
</files_info>
<!-- END SYSTEM CONTEXT -->`
}

// PlanPreviews lists the files to send as a preview: every file that gets
// shorter by it, once the request with whole files is over the threshold.
// Tools are the definitions the request will have.
func PlanPreviews(messages, tools []any, threshold float64) []string {
	count := countAll(messages, tools, nil)
	if adjusted(count.total()) <= threshold {
		return nil
	}
	var ids []string
	for _, message := range messages {
		if get(message, "role") != "user" {
			continue
		}
		for _, file := range array(get(message, "fileList")) {
			content := js.AsString(get(file, "content"))
			if js.Units(content) <= previewLimit || isOversizedFile(content, get(file, "originalCharCount")) || slices.Contains(ids, js.String(get(file, "id"))) {
				continue
			}
			if _, body := previewFile(content, nil); tokenestimator.TextTokens(content) > tokenestimator.TextTokens(body) {
				ids = append(ids, js.String(get(file, "id")))
			}
		}
	}
	return ids
}
