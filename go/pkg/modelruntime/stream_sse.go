package modelruntime

import (
	"bytes"
	"errors"
	"io"
	"net"
	"strings"
	"syscall"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of the server-sent event decoders in the OpenAI and Anthropic SDKs.

// serverEvent is one decoded event. Named is false without an event field.
type serverEvent struct {
	Name  string
	Named bool
	Data  string
}

// byteSource reads a response body without waiting for more than one read.
type byteSource struct {
	body   io.Reader
	buffer [32 << 10]byte
	// heard is told of what arrives: every line of server-sent events, or every
	// read of another format.
	heard func()
	// events is set by a reader that calls event itself, so that what lies
	// between the events does not count.
	events bool
	lines  *eventLines
}

// serverSent says that the body holds server-sent events. The legacy engine only
// takes the comments out for who listens, and some readers then answer otherwise.
func (s *byteSource) serverSent() {
	if s.heard != nil {
		s.lines = &eventLines{}
	}
}

// event is called for every event, whatever is in it.
func (s *byteSource) event() {
	if s.heard != nil {
		s.heard()
	}
}

// next returns nil at the end. A lost connection is an error the way fetch reports it.
func (s *byteSource) next() ([]byte, *ModelError) {
	for {
		n, err := s.body.Read(s.buffer[:])
		chunk := s.buffer[:n]
		switch {
		case s.lines != nil:
			chunk = s.lines.withoutComments(chunk, s.event)
		case n > 0 && !s.events:
			s.event()
		}
		if len(chunk) > 0 {
			return chunk, nil
		}
		if n > 0 {
			continue
		}
		if errors.Is(err, io.EOF) {
			return nil, nil
		}
		if err != nil {
			return nil, lostConnection(err)
		}
	}
}

// eventLines follows the lines of server-sent events across the reads. The
// legacy engine has the same rules in core/providerEvents.ts.
type eventLines struct{ at linePlace }

type linePlace int

const (
	lineStart linePlace = iota
	inLine
	inComment
	// afterComment is behind a \r, whose \n may follow.
	afterComment
)

// withoutComments takes the comments out of a read, in place, and calls line
// for every line that ends in it and is not blank. A comment is the sign of
// life of a provider that has nothing to say yet, but some of the readers lose
// an event that comes right after one.
func (l *eventLines) withoutComments(chunk []byte, line func()) []byte {
	kept := chunk[:0]
	for _, c := range chunk {
		if l.at == afterComment {
			l.at = lineStart
			if c == '\n' {
				continue
			}
		}
		switch {
		case c != '\n' && c != '\r':
			if l.at == lineStart {
				l.at = inLine
				if c == ':' {
					l.at = inComment
				}
			}
		case l.at == inComment:
			line()
			l.at = lineStart
			if c == '\r' {
				l.at = afterComment
			}
			continue
		default:
			if l.at == inLine {
				line()
			}
			l.at = lineStart
		}
		if l.at != inComment {
			kept = append(kept, c)
		}
	}
	return kept
}

func lostConnection(err error) *ModelError {
	cause := &ModelError{Name: "Error", Message: err.Error(), code: js.Undefined}
	// Its text goes into the message of the user. Go would name our address there.
	var socket *net.OpError
	if errors.As(err, &socket) && socket.Err != nil {
		cause.Message = socket.Op + " " + socket.Err.Error()
	}
	switch {
	case errors.Is(err, io.ErrUnexpectedEOF):
		cause = &ModelError{Name: "SocketError", Message: "other side closed", code: "UND_ERR_SOCKET"}
	case errors.Is(err, syscall.ECONNRESET):
		cause.Message, cause.code = "read ECONNRESET", "ECONNRESET"
	}
	return &ModelError{Name: "TypeError", Message: "terminated", Cause: cause}
}

// lineDecoder splits lines that end in \n, \r or \r\n. A final \r waits for
// what follows it.
type lineDecoder struct {
	buffer []byte
	at     int
}

func (d *lineDecoder) decode(chunk []byte, line func(string)) {
	d.buffer = append(d.buffer, chunk...)
	start := 0
	for d.at < len(d.buffer) {
		end := d.at
		switch d.buffer[end] {
		case '\n':
			d.at++
		case '\r':
			if end+1 == len(d.buffer) {
				d.buffer = d.buffer[start:]
				d.at -= start
				return
			}
			d.at++
			if d.buffer[d.at] == '\n' {
				d.at++
			}
		default:
			d.at++
			continue
		}
		line(decodeText(d.buffer[start:end]))
		start = d.at
	}
	d.buffer = append(d.buffer[:0], d.buffer[start:]...)
	d.at -= start
}

// decodeText is TextDecoder.decode, which also drops a byte order mark.
func decodeText(b []byte) string {
	return js.DecodeUTF8(bytes.TrimPrefix(b, []byte("\xEF\xBB\xBF")))
}

// eventDecoder collects the fields of one event. A blank line completes it.
type eventDecoder struct {
	event serverEvent
	data  []string
}

func (d *eventDecoder) line(line string) (serverEvent, bool) {
	line = strings.TrimSuffix(line, "\r")
	if line == "" {
		if d.event.Name == "" && len(d.data) == 0 {
			return serverEvent{}, false
		}
		event := d.event
		event.Data = strings.Join(d.data, "\n")
		*d = eventDecoder{}
		return event, true
	}
	if strings.HasPrefix(line, ":") {
		return serverEvent{}, false
	}
	field, value, _ := strings.Cut(line, ":")
	value = strings.TrimPrefix(value, " ")
	switch field {
	case "event":
		d.event.Name, d.event.Named = value, true
	case "data":
		d.data = append(d.data, value)
	}
	return serverEvent{}, false
}

// afterBlankLine is findDoubleNewlineIndex, starting no earlier than from.
func afterBlankLine(b []byte, from int) int {
	for i := max(from, 0); i+1 < len(b); i++ {
		switch {
		case b[i] == '\n' && b[i+1] == '\n', b[i] == '\r' && b[i+1] == '\r':
			return i + 2
		case b[i] == '\r' && b[i+1] == '\n' && i+3 < len(b) && b[i+2] == '\r' && b[i+3] == '\n':
			return i + 4
		}
	}
	return -1
}

// serverEvents yields the events of a response as they complete, until yield
// returns false.
func serverEvents(source *byteSource, yield func(serverEvent) bool) *ModelError {
	var (
		pending []byte
		scanned int
		lines   lineDecoder
		events  eventDecoder
		stopped bool
	)
	source.serverSent()
	deliver := func(line string) {
		if stopped {
			return
		}
		if event, ok := events.line(line); ok {
			stopped = !yield(event)
		}
	}
	for !stopped {
		chunk, err := source.next()
		if err != nil {
			return err
		}
		if chunk == nil {
			break
		}
		pending = append(pending, chunk...)
		for !stopped {
			end := afterBlankLine(pending, scanned)
			if end < 0 {
				scanned = max(0, len(pending)-3)
				break
			}
			lines.decode(pending[:end], deliver)
			pending, scanned = append(pending[:0], pending[end:]...), 0
		}
	}
	if !stopped {
		lines.decode(pending, deliver)
	}
	if !stopped && len(lines.buffer) > 0 {
		lines.decode([]byte{'\n'}, deliver)
	}
	return nil
}
