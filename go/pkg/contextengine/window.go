package contextengine

import (
	"fmt"
	"math"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

const (
	fileInlineMaxChars = 100_000
	filePreviewChars   = 4000
	maxReadWindowChars = 10_000
)

// sliceHead keeps the start of a text without splitting a surrogate pair.
func sliceHead(s string, limit int) string {
	if js.Units(s) <= limit {
		return s
	}
	return js.TrimHighSurrogate(js.Head(s, max(0, limit)))
}

type textWindow struct {
	content                     string
	end, totalChars, totalLines int
	truncated, cut              bool
	cutKept, cutLine, cutTotal  int
}

// windowHead is sliceTextWindow from the first line with a character budget.
func windowHead(s string, budget int) textWindow {
	lines := strings.Split(s, "\n")
	w := textWindow{totalChars: js.Units(s), totalLines: len(lines)}
	var selected []string
	used := 0
	for i, line := range lines {
		separator := 0
		if len(selected) > 0 {
			separator = 1
		}
		length := js.Units(line)
		if next := used + separator + length; next <= budget {
			selected, used = append(selected, line), next
			continue
		}
		// A line that fits a later window whole is left for it.
		if rest := budget - used - separator; length > budget && rest > 0 {
			kept := sliceHead(line, rest)
			selected = append(selected, kept)
			w.cut, w.cutKept, w.cutLine, w.cutTotal = true, js.Units(kept), i+1, length
		}
		break
	}
	w.content, w.end = strings.Join(selected, "\n"), len(selected)
	w.truncated = w.end < w.totalLines || w.cut
	return w
}

// previewLong shortens a long file to its start, with a note on how to go on.
func previewLong(content string, canRead bool, fileID any, force bool, original any) (attributes, body string) {
	length := float64(js.Units(content))
	stored, hasOriginal := number(original)
	cutAtParse := hasOriginal && stored > length
	if !force && length <= fileInlineMaxChars && !cutAtParse {
		return "", content
	}
	w := windowHead(content, filePreviewChars)
	attributes = fmt.Sprintf(` lines="1-%d" total_lines="%d" total_chars="%d" truncated="%t"`, w.end, w.totalLines, w.totalChars, w.truncated || cutAtParse)
	if cutAtParse {
		attributes += fmt.Sprintf(` original_chars="%s"`, text(original))
	}
	body = w.content + "\n[This is a preview, not the complete file, and no tool to read the rest is available here. Answer from the preview, and tell the user when the answer depends on the omitted part.]"
	if canRead {
		body = w.content + "\n[This is a preview, not the complete file. Do not ask the user to paste the rest.]"
	}
	next := func(line int) string {
		return fmt.Sprintf(`call readAttachment with fileId="%s" and offset=%d`, text(fileID), line)
	}
	size := fmt.Sprintf("%d lines, %d characters", w.totalLines, w.totalChars)
	var notes []string
	switch {
	case w.cut && canRead && w.cutTotal <= maxReadWindowChars:
		notes = append(notes, fmt.Sprintf("[Showing lines 1-%d of %s. Line %d is %d characters long and was cut at %d. To read it in full and continue, %s.]",
			w.cutLine, size, w.cutLine, w.cutTotal, w.cutKept, next(w.cutLine)))
	case w.cut:
		more := ""
		if w.cutLine < w.totalLines {
			more = fmt.Sprintf(" Lines %d-%d were left out.", w.cutLine+1, w.totalLines)
			if canRead {
				more = " To continue with the next line, " + next(w.cutLine+1) + "."
			}
		}
		notes = append(notes, fmt.Sprintf("[Showing lines 1-%d of %s. Line %d is %d characters long and was cut at %d; the rest of that line cannot be paged.%s]",
			w.cutLine, size, w.cutLine, w.cutTotal, w.cutKept, more))
	case w.truncated:
		more := fmt.Sprintf(" Lines %d-%d were left out.", w.end+1, w.totalLines)
		if canRead {
			more = " To continue, " + next(w.end+1) + "."
		}
		notes = append(notes, fmt.Sprintf("[Showing lines 1-%d of %s.%s]", w.end, size, more))
	}
	if cutAtParse {
		notes = append(notes, fmt.Sprintf("[The stored text is incomplete: only the first %d of the original %s characters were kept, ending at line %d. Paging cannot go past that point. If the task needs the rest (for example aggregating a whole table), process the original file in a code sandbox or at its local path when available.]",
			w.totalChars, text(original), w.totalLines))
	}
	if notes != nil {
		body += "\n" + strings.Join(notes, "\n")
	}
	return attributes, body
}

func dateOnly(value any) string {
	millis := toMillis(value)
	if math.IsNaN(millis) {
		return ""
	}
	return isoDay(millis)
}

func isoDay(millis float64) string { return js.Head(js.ISOString(millis), 10) }

// toMillis is `new Date(value).getTime()`.
func toMillis(value any) float64 {
	switch value := value.(type) {
	case nil:
		return 0
	case float64:
		return math.Trunc(value) + 0
	case string:
		return js.ParseDate(value)
	}
	return math.NaN()
}
