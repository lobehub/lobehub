package devicetool

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// target is a path a shell command reads, writes or enters.
type target struct {
	path      string
	directory bool
}

const maxTargets = 5

var (
	heredocWord     = js.MustRegexp(`^[\w.-]+`, false)
	shellName       = js.MustRegexp(`^(?:ba|da|k)?sh$|^zsh$`, false)
	shellFlag       = js.MustRegexp(`^-[A-Z]+$`, true)
	drivePath       = js.MustRegexp(`^[A-Za-z]:[\\/]`, false)
	expands         = js.MustRegexp("[$*?[\\]{}`]", false)
	countFlag       = js.MustRegexp(`^[+-]?\d+$`, false)
	outputRedirect  = js.MustRegexp(`^(?:\d*|&)>>?(.*)$`, false)
	shellAssignment = js.MustRegexp(`^[A-Z_a-z]\w*=`, false)

	readCommands    = []string{"bat", "cat", "head", "less", "more", "nl", "sed", "tail", "tee"}
	commandPrefixes = []string{"builtin", "command", "exec", "nohup", "sudo", "time"}
	optionsOf       = map[string][]string{
		"head": {"-c", "-n", "--bytes", "--lines"},
		"sed":  {"-e", "-f"},
		"tail": {"-c", "-n", "--bytes", "--lines"},
	}
)

type heredoc struct {
	delimiter string
	tabs      bool
}

// heredocAt reads `<<EOF` and its variants at a position. End is 0 when there
// is none.
func heredocAt(text string, at int) (end int, doc heredoc) {
	if !strings.HasPrefix(text[at:], "<<") || strings.HasPrefix(text[at:], "<<<") || at > 0 && text[at-1] == '<' {
		return 0, doc
	}
	i := at + 2
	if doc.tabs = strings.HasPrefix(text[i:], "-"); doc.tabs {
		i++
	}
	i += len(text[i:]) - len(strings.TrimLeft(text[i:], " \t"))
	quote := ""
	if i < len(text) && (text[i] == '\'' || text[i] == '"') {
		quote = text[i : i+1]
		i++
	}
	word := heredocWord.Find(text[i:])
	if word == nil {
		return 0, doc
	}
	doc.delimiter = word.Groups[0]
	i += len(doc.delimiter)
	if !strings.HasPrefix(text[i:], quote) {
		return 0, doc
	}
	return i + len(quote), doc
}

func skipHeredocs(text string, i int, docs []heredoc) int {
	for _, doc := range docs {
		for i < len(text) {
			line, _, more := strings.Cut(text[i:], "\n")
			if i += len(line); more {
				i++
			}
			if doc.tabs {
				line = strings.TrimLeft(line, "\t")
			}
			if line == doc.delimiter {
				break
			}
		}
	}
	return i
}

// shellWords splits a command at spaces. It is false when a quote stays open.
func shellWords(text string) ([]string, bool) {
	var out []string
	var current strings.Builder
	var docs []heredoc
	started := false
	flush := func() {
		if started {
			out = append(out, current.String())
			current.Reset()
			started = false
		}
	}
	for i := 0; i < len(text); {
		switch c := text[i]; c {
		case '\'':
			end := strings.IndexByte(text[i+1:], '\'')
			if end < 0 {
				return nil, false
			}
			current.WriteString(text[i+1 : i+1+end])
			started = true
			i += end + 2
		case '"':
			for i++; ; i++ {
				if i >= len(text) {
					return nil, false
				}
				if text[i] == '"' {
					i++
					break
				}
				// JavaScript's `includes` finds the empty string, so a final
				// backslash takes this way too, and the quote stays open.
				if text[i] == '\\' && i+1 < len(text) && strings.IndexByte("\"\\$`", text[i+1]) >= 0 {
					i++
				}
				current.WriteByte(text[i])
			}
			started = true
		case '\\':
			if strings.HasPrefix(text[i:], "\\\n") {
				i += 2
				continue
			}
			if i++; i < len(text) {
				current.WriteByte(text[i])
				i++
			}
			started = true
		case '\n':
			flush()
			out = append(out, ";")
			i = skipHeredocs(text, i+1, docs)
			docs = nil
		default:
			if space := len(text[i:]) - len(strings.TrimLeftFunc(text[i:], js.IsSpace)); space > 0 {
				// A line break among them ends the command, so take one at a time.
				flush()
				i += len(string([]rune(text[i : i+space])[:1]))
				continue
			}
			if c == '<' {
				if end, doc := heredocAt(text, i); end > 0 {
					flush()
					docs = append(docs, doc)
					i = end
					continue
				}
			}
			current.WriteByte(c)
			started = true
			i++
		}
	}
	flush()
	return out, true
}

func splitAtOperators(words []string) (out [][]string) {
	var current []string
	for _, w := range append(slices.Clone(words), ";") {
		switch w {
		case "&&", "||", ";", "|", "&":
			if len(current) > 0 {
				out = append(out, current)
			}
			current = nil
		default:
			current = append(current, w)
		}
	}
	return out
}

func baseName(path string) string { return path[strings.LastIndexByte(path, '/')+1:] }

// openWrapper replaces `sh -c '…'` by the commands it runs.
func openWrapper(command []string) [][]string {
	if !shellName.Test(baseName(command[0])) {
		return [][]string{command}
	}
	script := false
	for _, w := range command[1:] {
		if shellFlag.Test(w) {
			script = script || strings.Contains(w, "c")
			continue
		}
		if !script {
			break
		}
		words, _ := shellWords(w)
		return splitAtOperators(words)
	}
	return [][]string{command}
}

func shellCommands(text string) (out [][]string) {
	words, _ := shellWords(text)
	for _, command := range splitAtOperators(words) {
		out = append(out, openWrapper(command)...)
	}
	return out
}

func isAbsolute(path string) bool {
	return strings.HasPrefix(path, "/") || strings.HasPrefix(path, "~") || drivePath.Test(path)
}

func isLiteral(word string) bool {
	return word != "" && word != "-" && !expands.Test(word) && !strings.HasPrefix(word, "/dev/")
}

// operands are the files a reading command names.
func operands(command string, args []string) (out []string) {
	script := command == "sed"
	for i := 0; i < len(args); i++ {
		switch w := args[i]; {
		case w == "--":
		case strings.HasPrefix(w, "-") && w != "-":
			if command == "sed" && (w == "-e" || w == "-f") {
				script = false
			}
			if slices.Contains(optionsOf[command], w) {
				i++
			}
		case countFlag.Test(w):
		case script:
			script = false
		default:
			out = append(out, w)
		}
	}
	return out
}

func splitRedirects(words []string) (args, outputs []string) {
	for i := 0; i < len(words); i++ {
		m := outputRedirect.Find(words[i])
		switch {
		case m == nil:
			if input := strings.TrimPrefix(words[i], "<"); input != "" {
				args = append(args, input)
			}
		case strings.HasPrefix(m.Groups[1], "&"):
		case m.Groups[1] != "":
			outputs = append(outputs, m.Groups[1])
		default:
			if i++; i < len(words) {
				outputs = append(outputs, words[i])
			}
		}
	}
	return args, outputs
}

// targetsOf lists the files and directories a command works in. A path the
// shell would still expand is left out.
func targetsOf(text string) (out []target) {
	base, lost := "", false
	join := func(path string) string {
		if base == "" || isAbsolute(path) {
			return path
		}
		return strings.TrimRight(base, `\/`) + "/" + path
	}
	add := func(path string, directory bool) {
		if !isLiteral(path) || lost && !isAbsolute(path) {
			return
		}
		path = join(path)
		if !slices.ContainsFunc(out, func(t target) bool { return t.path == path }) {
			out = append(out, target{path, directory})
		}
	}
	for _, command := range shellCommands(text) {
		for _, words := range splitSemicolons(command) {
			for len(words) > 0 && (shellAssignment.Test(words[0]) || slices.Contains(commandPrefixes, words[0])) {
				words = words[1:]
			}
			if len(words) == 0 || baseName(words[0]) == "" {
				continue
			}
			name := baseName(words[0])
			args, outputs := splitRedirects(words[1:])
			switch {
			case name == "cd" || name == "pushd":
				at := slices.IndexFunc(args, func(w string) bool { return !strings.HasPrefix(w, "-") })
				if at >= 0 && isLiteral(args[at]) && (!lost || isAbsolute(args[at])) {
					add(args[at], true)
					base, lost = join(args[at]), false
				} else {
					lost = true
				}
			case slices.Contains(readCommands, name):
				for _, path := range operands(name, args) {
					add(path, false)
				}
			}
			for _, path := range outputs {
				add(path, false)
			}
			if len(out) >= maxTargets {
				return out[:maxTargets]
			}
		}
	}
	return out
}

// splitSemicolons splits further at words that end in `;`.
func splitSemicolons(words []string) (out [][]string) {
	var current []string
	flush := func() {
		if len(current) > 0 {
			out = append(out, current)
		}
		current = nil
	}
	for _, w := range words {
		if len(w) > 1 && strings.HasSuffix(w, ";") {
			current = append(current, w[:len(w)-1])
			flush()
		} else {
			current = append(current, w)
		}
	}
	flush()
	return out
}
