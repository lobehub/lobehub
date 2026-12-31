package modelruntime

import (
	"encoding/hex"
	"net/url"
	"regexp"
	"strings"
)

// How the TypeScript runtime treats the address of a file: `new URL` decides
// whether it is one, and node-fetch reads it.

// cleanURL drops what the URL parser ignores.
func cleanURL(s string) string {
	s = strings.TrimFunc(s, func(r rune) bool { return r <= ' ' })
	return strings.NewReplacer("\t", "", "\n", "", "\r", "").Replace(s)
}

var schemePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9+.-]*:`)

// urlScheme is empty when `new URL` would refuse the address.
func urlScheme(s string) string {
	s = cleanURL(s[:min(len(s), 4096)])
	scheme := strings.ToLower(schemePattern.FindString(s))
	switch scheme {
	case "http:", "https:":
		// Only the host can be wrong. A path may hold a bare percent sign.
		rest := strings.TrimLeft(s[len(scheme):], `/\`)
		if end := strings.IndexAny(rest, `/\?#`); end >= 0 {
			rest = rest[:end]
		}
		if u, err := url.Parse(scheme + "//" + rest); err != nil || u.Host == "" {
			return ""
		}
	}
	return strings.TrimSuffix(scheme, ":")
}

func isURL(s string) bool { return urlScheme(s) != "" }

// readDataURL is node-fetch's answer to a data URL. A file without content is
// one too: its URI has nothing after the comma.
func readDataURL(uri string) (*Media, bool) {
	meta, data, found := strings.Cut(cleanURL(uri)[len("data:"):], ",")
	if !found {
		return nil, false
	}
	var escaped strings.Builder
	for i := range len(meta) {
		if c := meta[i]; c < ' ' || c > '~' {
			escaped.WriteString("%" + strings.ToUpper(hex.EncodeToString([]byte{c})))
		} else {
			escaped.WriteByte(c)
		}
	}
	fields := strings.Split(escaped.String(), ";")
	mime, base64, charset := fields[0], false, false
	if mime == "" {
		mime = "text/plain"
	}
	for _, field := range fields[1:] {
		switch {
		case field == "base64":
			base64 = true
		case field != "":
			mime += ";" + field
			charset = charset || strings.HasPrefix(field, "charset=") && field != "charset="
		}
	}
	if fields[0] == "" && !charset {
		mime += ";charset=US-ASCII"
	}
	if data = unescape(data); base64 {
		return &Media{MIME: mime, Data: decodeBase64(data)}, true
	}
	return &Media{MIME: mime, Data: []byte(data)}, true
}

// unescape is the JavaScript function of that name, keeping the low byte of each character.
func unescape(s string) string {
	if !strings.Contains(s, "%") {
		return s
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '%' {
			if i+6 <= len(s) && s[i+1] == 'u' {
				if b, err := hex.DecodeString(s[i+2 : i+6]); err == nil {
					out = append(out, b[1])
					i += 5
					continue
				}
			}
			if i+3 <= len(s) {
				if b, err := hex.DecodeString(s[i+1 : i+3]); err == nil {
					out = append(out, b[0])
					i += 2
					continue
				}
			}
		}
		out = append(out, s[i])
	}
	return string(out)
}
