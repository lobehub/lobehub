package devicetool

import (
	"math"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Shell searches that walk a whole home folder or file system run for minutes,
// so they are answered before they reach the device. This knows the common
// shapes and is no shell interpreter: it has to refuse exactly what the
// previous engine refuses.

// word is a part of a command. Quoted parts are no operators, and the shell
// expands only an unquoted leading tilde.
type word struct {
	text          string
	quoted, tilde bool
}

// token is a word or, when operator is set, what stands between two commands.
type token struct {
	word
	operator string
}

type segment struct {
	// piped tells that the command reads something besides its files.
	piped bool
	words []word
}

type search struct {
	program, root string
	// wide is a search from a home folder or above. Otherwise it is one over a
	// whole project that leaves nothing out.
	wide bool
}

func splitWords(command string) []token {
	var out []token
	var current word
	var text strings.Builder
	started := false
	flush := func() {
		if started {
			current.text = text.String()
			out = append(out, token{word: current})
		}
		text.Reset()
		current, started = word{}, false
	}
	quote := byte(0)
	for i := 0; i < len(command); i++ {
		c := command[i]
		at := func(j int) byte {
			if j < 0 || j >= len(command) {
				return 0
			}
			return command[j]
		}
		switch {
		case quote != 0:
			switch {
			case c == quote:
				quote = 0
			case c == '\\' && quote == '"' && i+1 < len(command):
				i++
				text.WriteByte(command[i])
			default:
				text.WriteByte(c)
			}
		case c == '\'' || c == '"':
			quote, started, current.quoted = c, true, true
		case c == '\\' && i+1 < len(command):
			if i++; command[i] != '\n' {
				text.WriteByte(command[i])
				started = true
			}
		case c == ' ' || c == '\t':
			flush()
		case c == '&' && at(i+1) == '&' || c == '|' && (at(i+1) == '|' || at(i+1) == '&'):
			flush()
			out = append(out, token{operator: command[i : i+2]})
			i++
		case c == '&' && (at(i-1) == '>' || at(i+1) == '>'):
			text.WriteByte(c)
			started = true
		case strings.IndexByte(";|&\n()", c) >= 0:
			flush()
			out = append(out, token{operator: string(c)})
		default:
			if !started && c == '~' {
				current.tilde = true
			}
			text.WriteByte(c)
			started = true
		}
	}
	flush()
	return out
}

var (
	redirection   = js.MustRegexp(`^(?:\d*|&)(?:>>?|<)&?(.*)$`, false)
	readsFile     = js.MustRegexp(`^\d*<`, false)
	assignment    = js.MustRegexp(`^[A-Za-z_]\w*=`, false)
	homeOf        = js.MustRegexp(`^~[^/\\]*$`, false)
	homeFolder    = js.MustRegexp(`^\/(?:Users|home)(?:\/[^/]+)?$`, false)
	windowsHome   = js.MustRegexp(`^[a-z]:(?:[/\\](?:users(?:[/\\][^/\\]+)?)?)?$`, true)
	windowsRef    = js.MustRegexp(`^%(?:userprofile|homepath)%$`, true)
	findOption    = js.MustRegexp(`^-(?:[HLP]|O\d*|D)$`, false)
	findCondition = js.MustRegexp(`^[-(!)]|^\\\(`, false)
	digitsOnly    = js.MustRegexp(`^\d+$`, false)
	shellScript   = js.MustRegexp(`^-[a-z]*c[a-z]*$`, false)
)

func withoutRedirections(words []word) (out []word) {
	for i := 0; i < len(words); i++ {
		if words[i].quoted {
			out = append(out, words[i])
		} else if m := redirection.Find(words[i].text); m == nil {
			out = append(out, words[i])
		} else if m.Groups[1] == "" {
			i++
		}
	}
	return out
}

func splitCommands(tokens []token) (out []segment) {
	all := []segment{{}}
	for _, t := range tokens {
		last := &all[len(all)-1]
		if t.operator == "" {
			last.words = append(last.words, t.word)
			continue
		}
		// `… | (rg x)`: the group reads the pipe.
		inherits := t.operator == "(" && len(last.words) == 0 && last.piped
		all = append(all, segment{piped: t.operator == "|" || t.operator == "|&" || inherits})
	}
	for _, s := range all {
		for _, w := range s.words {
			s.piped = s.piped || !w.quoted && readsFile.Test(w.text)
		}
		if s.words = withoutRedirections(s.words); len(s.words) > 0 {
			out = append(out, s)
		}
	}
	return out
}

func trimSlashes(path string) string {
	if js.Units(path) <= 1 {
		return path
	}
	if short := strings.TrimRight(path, `/\`); short != "" {
		return short
	}
	return path[:1]
}

// isWide reports a path that covers a home folder or more.
func isWide(w word) bool {
	path := trimSlashes(w.text)
	switch path {
	case "$HOME", "${HOME}", "/", "/root", "/Volumes", "/System":
		return true
	}
	return w.tilde && homeOf.Test(path) || homeFolder.Test(path) || windowsHome.Test(path) || windowsRef.Test(path)
}

// Without a directory the device works in the home folder.
func isWideDirectory(directory string) bool {
	return directory == "" || isWide(word{text: directory, tilde: true})
}

func isHere(path string) bool { return path == "." || path == "./" }

// walks reports whether a search from this root is wide, given whether the
// command itself runs in a wide directory.
func (w word) walks(wide bool) bool { return isWide(w) || isHere(w.text) && wide }

func firstWide(roots []word, wide bool) *word {
	if i := slices.IndexFunc(roots, func(w word) bool { return w.walks(wide) }); i >= 0 {
		return &roots[i]
	}
	return nil
}

func programName(w word) string { return w.text[strings.LastIndexAny(w.text, `/\`)+1:] }

// unwrap drops what stands before the real program.
func unwrap(words []word) []word {
	for len(words) > 0 {
		if assignment.Test(words[0].text) {
			words = words[1:]
			continue
		}
		if !slices.Contains([]string{"sudo", "time", "nice", "nohup", "command", "exec", "env", "caffeinate"}, programName(words[0])) {
			break
		}
		words = words[1:]
		for len(words) > 0 && strings.HasPrefix(words[0].text, "-") {
			words = words[1:]
		}
	}
	return words
}

func checkFind(args []word, wide bool) *search {
	i := 0
	for i < len(args) && findOption.Test(args[i].text) {
		if args[i].text == "-D" {
			i++
		}
		i++
	}
	var roots []word
	for ; i < len(args) && !findCondition.Test(args[i].text); i++ {
		roots = append(roots, args[i])
	}
	if len(roots) == 0 {
		roots = []word{{text: "."}}
	}
	if at := slices.IndexFunc(args, func(w word) bool { return w.text == "-maxdepth" }); at >= 0 && at+1 < len(args) {
		if depth := js.ToNumber(args[at+1].text); !math.IsNaN(depth) && !math.IsInf(depth, 0) && depth <= 2 {
			return nil
		}
	}
	if root := firstWide(roots, wide); root != nil {
		return &search{program: "find", root: root.text, wide: true}
	}
	return nil
}

type options struct {
	given       map[string][]word
	positionals []word
}

func (o options) has(names ...string) bool {
	return slices.ContainsFunc(names, func(name string) bool { _, ok := o.given[name]; return ok })
}

func (o options) values(names ...string) (out []word) {
	for _, name := range names {
		out = append(out, o.given[name]...)
	}
	return out
}

// readOptions separates options and their values from the rest, so that a
// value is not taken for a root. The words after a stop belong to another
// command.
func readOptions(args []word, takesValue func(name string, next *word) bool, stops string) options {
	o := options{given: map[string][]word{}}
	add := func(name string, value ...word) { o.given[name] = append(o.given[name], value...) }
	next := func(i int) *word {
		if i+1 < len(args) {
			return &args[i+1]
		}
		return nil
	}
	isStop := func(name string) bool { return slices.Contains(strings.Fields(stops), name) }
	// An option that ends the command has no value.
	detached := func(name string, i *int) {
		if value := next(*i); value != nil {
			add(name, *value)
		} else {
			add(name)
		}
		*i++
	}
	for i := 0; i < len(args); i++ {
		text := args[i].text
		if text == "--" {
			o.positionals = append(o.positionals, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(text, "-") || text == "-" {
			o.positionals = append(o.positionals, args[i])
			continue
		}
		if long, ok := strings.CutPrefix(text, "--"); ok {
			name, value, attached := strings.Cut(long, "=")
			switch {
			case isStop(name):
				return o
			case attached:
				add(name, word{text: value})
			case takesValue(name, next(i)):
				detached(name, &i)
			default:
				add(name)
			}
			continue
		}
		for at, letter := range text {
			if at == 0 {
				continue
			}
			name, attached := string(letter), text[at+len(string(letter)):]
			if isStop(name) {
				return o
			}
			following := next(i)
			if attached != "" {
				following = nil
			}
			if !takesValue(name, following) {
				add(name)
				continue
			}
			if attached != "" {
				add(name, word{text: attached})
			} else {
				detached(name, &i)
			}
			break
		}
	}
	return o
}

func oneOf(names string) func(string, *word) bool {
	set := map[string]bool{}
	for _, name := range strings.Fields(names) {
		set[name] = true
	}
	return func(name string, _ *word) bool { return set[name] }
}

var (
	grepValues = oneOf("e f m A B C d D regexp file max-count after-context before-context context directories devices include exclude exclude-dir exclude-from binary-files label group-separator")
	rgValues   = oneOf("e f E m j g d t T A B C M r regexp file pre pre-glob dfa-size-limit encoding engine max-count regex-size-limit threads glob iglob ignore-file max-depth maxdepth max-filesize type type-not type-add type-clear after-context before-context color colors context context-separator field-context-separator field-match-separator hostname-bin hyperlink-format max-columns path-separator replace sort sortr generate")
	agValues   = oneOf("A B G g m p W ackmate-dir-filter color-line-number color-match color-path depth filename-pattern file-search-regex ignore ignore-dir left-context right-context max-count pager path-to-ignore width workers")
	fdValues   = oneOf("d E t e S o c j C and max-depth maxdepth min-depth exact-depth exclude type extension size changed-within change-newer-than newer changed-after changed-before change-older-than older owner format batch-size ignore-file color ignore-contain threads max-buffer-time max-results base-directory path-separator search-path")
)

func rest(words []word) []word {
	if len(words) == 0 {
		return nil
	}
	return slices.Clone(words[1:])
}

func checkGrep(program string, args []word, wide bool, directory string) *search {
	o := readOptions(args, grepValues, "")
	if program != "rgrep" && !o.has("r", "R", "recursive", "dereference-recursive") &&
		!slices.ContainsFunc(o.values("d", "directories"), func(w word) bool { return w.text == "recurse" }) {
		return nil
	}
	roots := o.positionals
	if !o.has("e", "f", "regexp", "file") {
		roots = rest(roots)
	}
	if len(roots) == 0 {
		roots = []word{{text: "."}}
	}
	if root := firstWide(roots, wide); root != nil {
		return &search{program: program + " -r", root: root.text, wide: true}
	}
	if o.has("exclude-dir") {
		return nil
	}
	for _, root := range roots {
		if isHere(root.text) || isDirectory(root.text, directory) {
			return &search{program: program + " -r", root: root.text}
		}
	}
	return nil
}

func isDirectory(path, directory string) bool {
	return directory != "" && trimSlashes(path) == trimSlashes(directory)
}

func checkContentSearch(program string, args []word, wide, piped bool) *search {
	takesValue, listing := rgValues, []string{"files"}
	if program == "ag" {
		listing = []string{"g", "filename-pattern"}
		takesValue = func(name string, next *word) bool {
			if name == "C" {
				return next != nil && digitsOnly.Test(next.text)
			}
			return agValues(name, next)
		}
	}
	o := readOptions(args, takesValue, "")
	lists := o.has(listing...)
	hasPattern := lists || program == "rg" && o.has("e", "f", "regexp", "file")
	if !hasPattern && len(o.positionals) == 0 {
		return nil
	}
	roots := o.positionals
	if !hasPattern {
		roots = rest(roots)
	}
	if len(roots) == 0 {
		if piped && !lists {
			return nil
		}
		roots = []word{{text: "."}}
	}
	if root := firstWide(roots, wide); root != nil {
		return &search{program: program, root: root.text, wide: true}
	}
	return nil
}

func checkFd(program string, args []word, wide bool) *search {
	o := readOptions(args, fdValues, "x X exec exec-batch")
	if o.has("h", "help", "V", "version") {
		return nil
	}
	var base *word
	if all := o.values("C", "base-directory"); len(all) > 0 {
		base = &all[len(all)-1]
		wide = base.walks(wide)
	}
	roots := append(rest(o.positionals), o.values("search-path")...)
	if len(roots) == 0 {
		roots = []word{{text: "."}}
	}
	root := firstWide(roots, wide)
	if root == nil {
		return nil
	}
	if base != nil && isHere(root.text) {
		root = base
	}
	return &search{program: program, root: root.text, wide: true}
}

func changeDirectory(args []word, wide bool, directory string) bool {
	at := slices.IndexFunc(args, func(w word) bool { return !strings.HasPrefix(w.text, "-") })
	switch {
	case at < 0 || isWide(args[at]):
		return true
	case isDirectory(args[at].text, directory):
		return false
	case isHere(args[at].text):
		return wide
	}
	// `cd ..` may climb anywhere. Only a named home folder counts.
	return false
}

// findSearch returns the first search of a command that is refused, or nil.
func findSearch(command, directory string) *search {
	return scanSearch(command, directory, isWideDirectory(directory), 0)
}

func scanSearch(command, directory string, wide bool, depth int) *search {
	for _, s := range splitCommands(splitWords(command)) {
		words := unwrap(s.words)
		if len(words) == 0 {
			continue
		}
		program, args := programName(words[0]), words[1:]
		var found *search
		switch program {
		case "cd", "pushd":
			wide = changeDirectory(args, wide, directory)
		case "sh", "bash", "zsh", "dash", "fish":
			if at := slices.IndexFunc(args, func(w word) bool { return shellScript.Test(w.text) }); depth < 3 && at >= 0 && at+1 < len(args) {
				found = scanSearch(args[at+1].text, directory, wide, depth+1)
			}
		case "find", "gfind":
			found = checkFind(args, wide)
		case "grep", "egrep", "fgrep", "ggrep", "rgrep":
			found = checkGrep(program, args, wide, directory)
		case "rg", "ag":
			found = checkContentSearch(program, args, wide, s.piped)
		case "fd", "fdfind":
			found = checkFd(program, args, wide)
		}
		if found != nil {
			return found
		}
	}
	return nil
}

// refuse is the result of a command that was not run.
func (s *search) refuse(directory string) *js.Object {
	where := "This run has no working directory."
	if directory != "" {
		where = "The working directory is " + directory + ", which is too broad to search as a whole."
	}
	where += " Do not scan the home folder to find a project: name a specific directory, or ask the user which directory to use."
	if !isWideDirectory(directory) {
		where = "The working directory is " + directory + "; search inside it."
	}
	problem := "`" + s.program + "` over `" + s.root + "` without --exclude-dir descends into node_modules, .git and build output, which takes minutes in a project."
	if s.wide {
		problem = "`" + s.program + "` from `" + s.root + "` walks the whole home folder or file system, which takes minutes."
	}
	return failed("UNBOUNDED_SEARCH", "Command not run: "+problem+" "+where+
		" Use grepContent, globFiles or searchFiles with a scope inside the project, or limit the shell command to a specific directory and skip heavy folders (e.g. `grep -rn --exclude-dir={node_modules,.git,.next,dist} PATTERN src`, or `rg PATTERN dir`, which honours .gitignore).")
}
