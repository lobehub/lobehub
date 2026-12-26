package provider

import (
	"net/url"
	"strings"
)

// pair is a parameter of an address. The order of a list of pairs is kept.
type pair struct{ name, value string }

// encode writes parameters like URLSearchParams in browsers and Node.
func encode(pairs []pair) string {
	var out strings.Builder
	for i, it := range pairs {
		if i > 0 {
			out.WriteByte('&')
		}
		out.WriteString(escape(it.name) + "=" + escape(it.value))
	}
	return out.String()
}

var browserEscapes = strings.NewReplacer("~", "%7E", "%2A", "*")

func escape(value string) string { return browserEscapes.Replace(url.QueryEscape(value)) }

// withParams adds parameters to an address, in its query or as its fragment. A
// parameter that is already in the query is replaced.
func withParams(address string, pairs []pair, fragment bool) (string, error) {
	parsed, err := url.Parse(address)
	if err != nil {
		return "", err
	}
	if scheme := strings.ToLower(parsed.Scheme); scheme == "http" || scheme == "https" {
		parsed.Host = strings.ToLower(parsed.Host)
		if scheme == "http" {
			parsed.Host = strings.TrimSuffix(parsed.Host, ":80")
		} else {
			parsed.Host = strings.TrimSuffix(parsed.Host, ":443")
		}
		if parsed.Path == "" {
			parsed.Path = "/"
		}
	}
	if fragment {
		parsed.Fragment, parsed.RawFragment = "", ""
		return parsed.String() + "#" + encode(pairs), nil
	}
	if len(pairs) == 0 {
		return parsed.String(), nil
	}
	var all []pair
	for part := range strings.SplitSeq(parsed.RawQuery, "&") {
		if part != "" {
			name, value, _ := strings.Cut(part, "=")
			all = append(all, pair{unescape(name), unescape(value)})
		}
	}
	for _, it := range pairs {
		all = set(all, it)
	}
	parsed.RawQuery, parsed.ForceQuery = encode(all), false
	return parsed.String(), nil
}

func set(all []pair, it pair) []pair {
	var out []pair
	placed := false
	for _, known := range all {
		switch {
		case known.name != it.name:
			out = append(out, known)
		case !placed:
			out, placed = append(out, it), true
		}
	}
	if !placed {
		out = append(out, it)
	}
	return out
}
