package agentruntime

import (
	"fmt"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// window is the part of a long text that the model sees: whole lines from the
// start, or the head of a line that is longer than the limit itself.
type window struct {
	content                         string
	endLine, totalLines, totalChars int
	// cut is the number of characters kept of the last line, or -1. The line
	// has cutChars in full.
	cut, cutChars int
}

func cutWindow(source string, limit int) window {
	lines := strings.Split(source, "\n")
	w := window{totalLines: len(lines), totalChars: js.Units(source), cut: -1}
	var kept []string
	used := 0
	for _, line := range lines {
		separator := min(len(kept), 1)
		size := js.Units(line)
		if used+separator+size <= limit {
			kept = append(kept, line)
			used += separator + size
			continue
		}
		if room := limit - used - separator; size > limit && room > 0 {
			head := js.TrimHighSurrogate(js.Head(line, room))
			kept = append(kept, head)
			w.cut, w.cutChars = js.Units(head), size
		}
		break
	}
	w.content, w.endLine = strings.Join(kept, "\n"), len(kept)
	return w
}

// notice tells the model what the window left out; it is empty for a whole text.
func (w window) notice() string {
	size := fmt.Sprintf("%d lines, %d characters", w.totalLines, w.totalChars)
	rest := ""
	if w.endLine < w.totalLines {
		rest = fmt.Sprintf(" Lines %d-%d were left out.", w.endLine+1, w.totalLines)
	}
	switch {
	case w.cut >= 0:
		return fmt.Sprintf("[Showing lines 1-%d of %s. Line %d is %d characters long and was cut at %d; the rest of that line cannot be paged.%s]",
			w.endLine, size, w.endLine, w.cutChars, w.cut, rest)
	case rest != "":
		return fmt.Sprintf("[Showing lines 1-%d of %s.%s]", w.endLine, size, rest)
	}
	return ""
}

// TruncateToolResult cuts a tool result to a number of characters and says so.
func TruncateToolResult(content string, limit int) string {
	if js.Units(content) <= limit {
		return content
	}
	w := cutWindow(content, limit)
	return w.content + "\n" + w.notice()
}
