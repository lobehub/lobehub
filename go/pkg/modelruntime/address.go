package modelruntime

import (
	"regexp"
	"strings"
)

// Port of utils/baseURL.

// address is everything up to the end of the host and port, then the rest.
var address = regexp.MustCompile(`(?is)^(\s*[a-z][\d+.a-z-]*:[/\\]*[^#/?\\]*)(.*)$`)

// rewritePath changes what follows the host of an address, and never the host:
// a pattern applied to the whole address can cut into it, or join the path to it.
func rewritePath(base string, rewrite func(path string) string) string {
	parts := address.FindStringSubmatch(base)
	if parts == nil {
		return rewrite(base)
	}
	next := rewrite(parts[2])
	if next != "" && !strings.ContainsAny(next[:1], `#/?\`) {
		next = "/" + next
	}
	return parts[1] + next
}

// stripPath removes the part of the path that matches.
func stripPath(base string, pattern *regexp.Regexp) string {
	return rewritePath(base, func(path string) string { return pattern.ReplaceAllString(path, "") })
}
