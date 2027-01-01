package devicetool

import (
	"path"
	"strings"
)

// Paths belong to the device, which may run Windows. These follow Node's
// `path.posix` and `path.win32` for absolute paths.
type paths struct{ windows bool }

func pathsFor(sample string) paths {
	return paths{drivePath.Test(sample) || strings.HasPrefix(sample, `\\`)}
}

func (p paths) isSlash(c byte) bool { return c == '/' || p.windows && c == '\\' }

// root splits off what `..` cannot leave. Absolute is false for `C:x`.
func (p paths) root(name string) (device string, absolute bool, rest string) {
	if !p.windows {
		return "", strings.HasPrefix(name, "/"), name
	}
	if len(name) >= 2 && name[1] == ':' && (name[0]|0x20 >= 'a' && name[0]|0x20 <= 'z') {
		return name[:2], len(name) > 2 && p.isSlash(name[2]), name[2:]
	}
	if len(name) >= 2 && p.isSlash(name[0]) && p.isSlash(name[1]) {
		server := strings.FieldsFunc(name[2:], func(r rune) bool { return r == '/' || r == '\\' })
		if len(server) >= 2 && !p.isSlash(name[2]) {
			after := strings.TrimLeft(name[2+len(server[0]):], `\/`)
			return `\\` + server[0] + `\` + server[1], true, after[len(server[1]):]
		}
	}
	return "", name != "" && p.isSlash(name[0]), name
}

func (p paths) normalize(name string) string {
	if name == "" {
		return "."
	}
	device, absolute, rest := p.root(name)
	trailing := rest != "" && p.isSlash(rest[len(rest)-1])
	if p.windows {
		rest = strings.ReplaceAll(rest, `\`, "/")
	}
	if absolute {
		rest = "/" + rest
	}
	if rest == "" {
		rest = "."
	}
	rest = path.Clean(rest)
	if trailing && rest != "/" {
		rest += "/"
	}
	if p.windows {
		rest = strings.ReplaceAll(rest, "/", `\`)
	}
	return device + rest
}

func (p paths) dir(name string) string {
	if !p.windows {
		// path.Dir also cleans, which Node does not.
		short := strings.TrimRight(name, "/")
		at := strings.LastIndexByte(short, '/')
		switch {
		case name == "" || at < 0 && !strings.HasPrefix(name, "/"):
			return "."
		case strings.TrimRight(short[:max(at, 0)], "/") == "":
			if strings.HasPrefix(name, "//") && at == 1 {
				return "//"
			}
			return "/"
		}
		return strings.TrimRight(short[:at], "/")
	}
	device, absolute, rest := p.root(name)
	lead := ""
	if absolute && rest != "" {
		lead, rest = rest[:1], strings.TrimLeft(rest[1:], "")
	}
	short := strings.TrimRight(rest, `\/`)
	at := strings.LastIndexAny(short, `\/`)
	switch {
	case at >= 0:
		return device + lead + strings.TrimRight(short[:at], `\/`)
	case device+lead == "":
		return "."
	}
	return device + lead
}

// resolve is the absolute form of a name in a directory.
func (p paths) resolve(directory, name string) string {
	full := name
	if device, absolute, rest := p.root(name); !absolute {
		full = directory + "/" + rest
		if own, _, inside := p.root(directory); device != "" {
			// `C:x` counts from the directory only when that is on the same drive.
			if !strings.EqualFold(device, own) {
				inside = ""
			}
			full = device + inside + `\` + rest
		}
	} else if device == "" && p.windows {
		own, _, _ := p.root(directory)
		full = own + name
	}
	full = p.normalize(full)
	if p.windows {
		return p.trim(full)
	}
	// A backslash at the end is a letter of the name here.
	if short := strings.TrimRight(full, "/"); short != "" {
		return short
	}
	return full
}

// trim drops the slashes at the end, but keeps a root whole.
func (p paths) trim(directory string) string {
	short := strings.TrimRight(directory, `\/`)
	if short == "" || len(short) == 2 && short[1] == ':' && drivePath.Test(short+"/") {
		return directory
	}
	return short
}
