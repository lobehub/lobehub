package provider

import (
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

const maxBody = 56 << 10

// Params are the parameters of a request that the endpoint knows. A value is a
// string, or a list when it was given more than once. An empty one counts as
// missing.
type Params map[string]any

func pick(values url.Values, allowed ...string) Params {
	out := Params{}
	for _, name := range allowed {
		switch given := values[name]; {
		case len(given) == 1 && given[0] != "":
			out[name] = given[0]
		case len(given) > 1:
			out[name] = given
		}
	}
	return out
}

func (p Params) has(name string) bool { return p[name] != nil }

func (p Params) get(name string) string {
	value, _ := p[name].(string)
	return value
}

// list returns every value of a parameter that may be repeated.
func (p Params) list(name string) []string {
	switch value := p[name].(type) {
	case string:
		return []string{value}
	case []string:
		return value
	case []any: // read back from the database
		var out []string
		for _, it := range value {
			if text, ok := it.(string); ok {
				out = append(out, text)
			}
		}
		return out
	}
	return nil
}

// repeated reports the parameters that were given twice, in the order of names.
func (p Params) repeated(names []string) error {
	var twice []string
	for _, name := range names {
		if _, single := p[name].(string); p.has(name) && !single {
			twice = append(twice, name)
			delete(p, name)
		}
	}
	if len(twice) > 0 {
		return invalidRequest("%s %s must not be provided twice", list(twice), plural("parameter", len(twice)))
	}
	return nil
}

func (p Params) require(names ...string) error {
	missing := slices.DeleteFunc(slices.Clone(names), p.has)
	if len(missing) > 0 {
		return invalidRequest("missing required %s %s", plural("parameter", len(missing)), list(missing))
	}
	return nil
}

func (p Params) scopes() []string { return strings.Fields(p.get("scope")) }

var scopeSyntax = regexp.MustCompile(`^[\x21\x23-\x5B\x5D-\x7E]+(?: [\x21\x23-\x5B\x5D-\x7E]+)*$`)

// form reads the body of a POST request.
func form(r *http.Request) (url.Values, error) {
	kind := r.Header.Get("Content-Type")
	if kind == "" {
		return url.Values{}, nil
	}
	if media, _, err := mime.ParseMediaType(kind); err != nil || media != "application/x-www-form-urlencoded" {
		return nil, invalidRequest("only application/x-www-form-urlencoded content-type bodies are supported on %s %s", r.Method, r.URL.Path)
	}
	body, err := body(r)
	if err != nil {
		return nil, err
	}
	return query(string(body)), nil
}

func body(r *http.Request) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	if err != nil || len(body) > maxBody {
		return nil, invalidRequest("failed to parse the request body")
	}
	return body, nil
}

// query decodes like Node: a broken escape stays as it is, so that a client
// gets the same answer as before.
func query(raw string) url.Values {
	out := url.Values{}
	for part := range strings.SplitSeq(raw, "&") {
		if part == "" {
			continue
		}
		name, value, _ := strings.Cut(part, "=")
		out.Add(unescape(name), unescape(value))
	}
	return out
}

func unescape(value string) string {
	decoded, err := url.QueryUnescape(value)
	if err != nil {
		return strings.ReplaceAll(value, "+", " ")
	}
	return strings.ToValidUTF8(decoded, "\uFFFD")
}
