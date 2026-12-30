package modelruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of StreamContinuation in @google/genai. Gemini gives a long output in
// parts. Each is the answer to a request of its own, the same one with the token
// that the part before brought. A token can also come in the middle, and then the
// answer goes on from there when the connection is lost.

// goesOn is the finish reason of a part that is not the last one.
const goesOn = "CONTINUATION"

// continued is what the model gateway says before the next part: there the SDK
// asks for it, and all parts arrive as one body. The part before may have broken
// off inside an event, which is dropped. CONTINUED in relay.ts of the gateway.
const continued = "event: agent-runtime.continued"

// refused goes in its place when the vendor did not answer with a part. What it
// said follows as an error.
const refused = "event: agent-runtime.refused"

// reconnects is how often a part without anything new is asked for again.
const reconnects = 3

// answerPart is what is known of the part that is read.
type answerPart struct {
	// from is the token the part was asked for with, token the last one it brought.
	from, token string
	// finish is nil while the part has not ended by itself.
	finish                  any
	blocked, written, began bool
	usage                   *js.Object
}

// answerParts follows an answer through its parts.
type answerParts struct {
	answerPart
	// before is the usage of the parts that ended.
	before *js.Object
	// idle is how many parts in a row brought nothing new.
	idle int
	// lost is the last error since something new came.
	lost *ModelError
}

// observe records a response and returns it the way it is passed on: with the
// usage of all parts so far, and without an end that is none.
func (p *answerParts) observe(response *js.Object) *js.Object {
	p.began = true
	p.blocked = p.blocked || response.Has("promptFeedback")
	if usage := js.AsObject(response.Get("usageMetadata")); usage != nil {
		if p.before != nil {
			usage = addUsage(p.before, usage)
			response.Set("usageMetadata", usage)
		}
		p.usage = usage
	}
	list, _ := js.AsArray(response.Get("candidates"))
	if len(list) == 0 {
		return response
	}
	candidate := js.AsObject(list[0])
	if parts, _ := js.AsArray(maybe(candidate.Get("content"), "parts")); len(parts) > 0 {
		p.written = true
	}
	finish := candidate.Get("finishReason")
	if !js.Nullish(finish) {
		p.finish = finish
	}
	if token := js.AsString(candidate.Get("continuationToken")); token != "" {
		p.token = token
	} else if !js.Nullish(finish) && finish != goesOn {
		p.token = ""
	}
	if finish == goesOn && p.token != "" {
		list = slices.Clone(list)
		list[0] = candidate.Without("finishReason")
		response.Set("candidates", list)
	}
	return response
}

// end is told how a part ended. It returns the token to ask for the next one with,
// or "" and the error the answer ends with, if any.
func (p *answerParts) end(failure *ModelError) (string, *ModelError) {
	part := p.answerPart
	if part.usage != nil {
		p.before = part.usage
	}
	if failure != nil && (failure.Name == "AbortError" || failure.Name == "ApiError" && !part.began) {
		return "", failure
	}
	if failure != nil {
		p.lost = failure
	} else if part.written || part.token != "" && part.token != part.from {
		p.lost = nil
	}
	next := p.next()
	switch {
	case next != "":
		p.answerPart = answerPart{from: next}
		return next, nil
	case failure != nil:
		return "", failure
	case part.finish == nil && !part.blocked:
		return "", p.lost
	}
	return "", nil
}

// skip begins the part that a gateway asked for.
func (p *answerParts) skip() {
	if p.usage != nil {
		p.before = p.usage
	}
	p.answerPart = answerPart{from: p.token}
}

func (p *answerParts) next() string {
	fresh := p.token != "" && p.token != p.from
	if p.blocked || p.finish != nil {
		p.idle = 0
		if p.blocked || p.finish != goesOn || !fresh {
			return ""
		}
		return p.token
	}
	if fresh {
		p.idle = 0
		return p.token
	}
	if p.written || p.idle >= reconnects {
		return ""
	}
	p.idle++
	return p.from
}

// addUsage is mergeUsageMetadata.
func addUsage(before, now *js.Object) *js.Object {
	sum := before.Clone()
	for key, value := range now.All() {
		old := before.Get(key)
		switch {
		case js.Nullish(value):
			continue
		case js.Nullish(old):
		case strings.HasSuffix(key, "TokensDetails"):
			value = addDetails(old, value)
		default:
			a, first := isNumber(old)
			b, second := isNumber(value)
			if first && second {
				value = a + b
			}
		}
		sum.Set(key, value)
	}
	return sum
}

// addDetails sums the tokens of each modality.
func addDetails(before, now any) []any {
	var sum []any
	for _, list := range []any{before, now} {
		items, _ := js.AsArray(list)
		for _, item := range items {
			modality, count := maybe(item, "modality"), js.Coalesce(maybe(item, "tokenCount"), 0.0)
			at := slices.IndexFunc(sum, func(known any) bool { return get(known, "modality") == modality })
			if at < 0 {
				sum = append(sum, js.Obj("modality", modality, "tokenCount", count))
				continue
			}
			known := js.AsObject(sum[at])
			known.Set("tokenCount", js.Add(known.Get("tokenCount"), count))
		}
	}
	return sum
}

// readGoogle reads an answer to the end of its last part. Between them it asks
// for the next one, unless a gateway does that and only marks it.
func (s *modelStream) readGoogle(parts *answerParts, yield func(document any)) *ModelError {
	stopped := func() bool { return s.stop != nil }
	events := googleEvents{source: s.body.source, marked: s.options.Continue == nil}
	failure := events.read(stopped, yield)
	for !stopped() {
		if events.next {
			parts.skip()
			unanswered := events.refused
			if failure = events.read(stopped, yield); failure != nil && unanswered {
				// The SDK puts the status only before an error inside of an answer.
				if _, said, found := strings.Cut(failure.Message, ". {"); found {
					failure.Message = "{" + said
				}
			}
			continue
		}
		if failure != nil && failure.observed {
			return failure
		}
		token, last := parts.end(failure)
		if token == "" {
			return last
		}
		if s.options.Continue == nil {
			for failure != nil && !events.next && !events.over {
				_ = events.read(stopped, func(any) {})
			}
			if !events.next {
				return failure
			}
			continue
		}
		if failure = s.askGoogle(token); failure == nil {
			events = googleEvents{source: s.body.source}
			failure = events.read(stopped, yield)
		}
	}
	return nil
}

// askGoogle asks for the part after a token.
func (s *modelStream) askGoogle(token string) *ModelError {
	answer, err := s.options.Continue(token)
	if err != nil {
		return unreachableGoogle(err)
	}
	s.body = responseOf(answer, s.options.Heard)
	if s.body.status < 200 || s.body.status > 299 {
		return s.googleStatusError()
	}
	s.body.source.serverSent()
	return nil
}

// After is the request for the part of an answer that follows a token.
func (r *Request) After(token string) (*Request, error) {
	value, err := js.Parse(string(r.Body))
	if err != nil {
		return nil, err
	}
	// The SDK puts the token there.
	body := js.Obj()
	for key, value := range js.AsObject(value).All() {
		if key == "generationConfig" {
			body.Set("continuationToken", token)
		}
		body.Set(key, value)
	}
	next := *r
	next.Body = js.Stringify(body.Set("continuationToken", token))
	return &next, nil
}
