// Package observe is what the services of the agent loop share so that people
// can watch them: one form for logs, and a port for metrics.
package observe

import (
	"io"
	"log/slog"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Engine tells these services from the previous engine, in logs and metrics.
const Engine = "go-v1"

// OperationID is the name of the field that finds a run in the logs of every
// service. LobeHub Server uses the same one.
const OperationID = "operationId"

// Info says which process speaks.
type Info struct {
	// Service is worker, watchdog or gateway.
	Service, Deployment, Release, Version string
}

// mostText is how much of an error or another text a line keeps.
const mostText = 2000

// NewLogger writes one JSON object per line. Levels are the numbers of the main
// server, which log searches filter by: 20 debug, 30 info, 40 warn, 50 error.
//
// Nothing that is logged may hold what people wrote or a credential. This is
// only the last line of defence: it takes the query and the account out of
// addresses, where signatures and passwords are, and cuts long texts.
func NewLogger(w io.Writer, info Info) *slog.Logger {
	base := []slog.Attr{slog.String("engine", Engine), slog.String("service", info.Service)}
	for _, a := range []slog.Attr{slog.String("deployment", info.Deployment), slog.String("release", info.Release), slog.String("version", info.Version)} {
		if a.Value.String() != "" {
			base = append(base, a)
		}
	}
	return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{ReplaceAttr: replace}).WithAttrs(base))
}

func replace(groups []string, a slog.Attr) slog.Attr {
	if a.Key == slog.LevelKey && len(groups) == 0 {
		if level, ok := a.Value.Any().(slog.Level); ok {
			return slog.Int(slog.LevelKey, number(level))
		}
	}
	switch a.Value.Kind() {
	case slog.KindString:
		return slog.String(a.Key, Clean(a.Value.String()))
	case slog.KindAny:
		if err, ok := a.Value.Any().(error); ok && err != nil {
			return slog.String(a.Key, Clean(err.Error()))
		}
	}
	return a
}

func number(level slog.Level) int {
	switch {
	case level < slog.LevelInfo:
		return 20
	case level < slog.LevelWarn:
		return 30
	case level < slog.LevelError:
		return 40
	}
	return 50
}

var (
	address = regexp.MustCompile(`[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"'<>\\]+`)
	bearer  = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[a-z0-9._~+/=-]{8,}`)
)

// Clean takes out of a text what an address can hide, and cuts it.
func Clean(text string) string {
	if strings.Contains(text, "://") {
		text = address.ReplaceAllStringFunc(text, func(raw string) string {
			u, err := url.Parse(raw)
			if err != nil {
				return "[address]"
			}
			if u.RawQuery != "" {
				u.RawQuery = "redacted"
			}
			if u.User != nil {
				u.User = url.User("redacted")
			}
			u.Fragment, u.RawFragment = "", ""
			return u.String()
		})
	}
	text = bearer.ReplaceAllString(text, "$1 redacted")
	if len(text) > mostText {
		cut := mostText
		for cut > 0 && !utf8.RuneStart(text[cut]) {
			cut--
		}
		text = text[:cut] + "…"
	}
	return text
}
