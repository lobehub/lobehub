package replay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/parity/request"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Statuses of a turn.
const (
	Replayed    = "replayed"          // the recording was used up, exactly
	Mismatch    = "mismatch"          // the engine did something the recording does not know
	Missing     = request.Missing     // the recording lacks something
	Unsupported = request.Unsupported // the recording holds something this version cannot replay
	Failed      = request.Failed      // bad input, or an error in here
)

// Built is the status of a request that was not sent, because the run has no
// capture service. The others are those of offline.Result.
const Built = "built"

// Config sets up a run. Without Capture the requests are only reported.
type Config struct {
	request.Config
	// Payloads receives every request as input of render-request, or is nil.
	Payloads io.Writer
	// Fresh starts every turn like one whose first request LobeHub Server leaves
	// to the engine. The results say so.
	Fresh bool
}

// Counts are the results by status.
type Counts struct{ Turns, Requests map[string]int }

// Code is the exit code for the results: 1 when something is wrong, 2 when
// only inputs are missing.
func (c Counts) Code() int {
	missing := 0
	for _, counts := range []map[string]int{c.Turns, c.Requests} {
		if counts[Failed]+counts[Unsupported]+counts[Mismatch] > 0 {
			return 1
		}
		missing += counts[Missing]
	}
	if missing > 0 {
		return 2
	}
	return 0
}

// Request is one model request of a turn, before it is converted.
type Request struct {
	Record string `json:"record"`
	request.Result
	// Messages and Tools are what the previous engine passed to
	// ModelRuntime.chat.
	Messages json.RawMessage `json:"messages"`
	Tools    json.RawMessage `json:"tools"`

	// single is the input of render-request.
	single object
}

// Turn is the result of one line of input. It follows its requests.
type Turn struct {
	Record   string `json:"record"`
	V        int    `json:"v"`
	Engine   string `json:"engine"`
	Line     int    `json:"line"`
	Commit   string `json:"commit,omitempty"`
	Op       string `json:"op,omitempty"`
	Status   string `json:"status"`
	Fresh    bool   `json:"fresh,omitempty"`
	Requests int    `json:"requests"`
	End      *End   `json:"end,omitempty"`
	// Rows are the messages the turn wrote, in that order, as they are stored in
	// the end. Groups are its summaries.
	Rows     []json.RawMessage `json:"rows,omitempty"`
	Groups   []json.RawMessage `json:"groups,omitempty"`
	Missing  []string          `json:"missing"`
	Problems []string          `json:"problems"`
	Warnings []string          `json:"warnings"`
	Error    *request.Failure  `json:"error,omitempty"`
}

// End is how the engine left the turn.
type End struct {
	Status string          `json:"status"`
	Reason string          `json:"reason,omitempty"`
	Finish string          `json:"finishReason,omitempty"`
	Error  json.RawMessage `json:"error,omitempty"`
}

type replay struct {
	turn     *Turn
	requests []*Request
}

// Run replays every line of in, in the order of the lines. A line never stops
// the others; the error reports trouble with the files.
func Run(ctx context.Context, config Config, in io.Reader, out io.Writer) (Counts, error) {
	counts := Counts{map[string]int{}, map[string]int{}}
	var sender *request.Sender
	if config.Capture != nil {
		sender = request.NewSender(config.Config)
	}
	write := func(to io.Writer, value any) error {
		encoder := json.NewEncoder(to)
		encoder.SetEscapeHTML(false)
		return encoder.Encode(value)
	}
	err := request.EachLine(in, config.Concurrency, func(line string, number int) *replay {
		done := config.replay(ctx, line, number)
		for _, request := range done.requests {
			request.settle(ctx, sender, number)
		}
		return done
	}, func(done *replay) error {
		var failed error
		for _, request := range done.requests {
			counts.Requests[request.Status]++
			failed = errors.Join(failed, write(out, request))
			if config.Payloads != nil {
				_, err := fmt.Fprintf(config.Payloads, "%s\n", js.Stringify(request.single))
				failed = errors.Join(failed, err)
			}
		}
		counts.Turns[done.turn.Status]++
		return errors.Join(failed, write(out, done.turn))
	})
	return counts, err
}

// settle sends the request, when there is a service to send it to.
func (r *Request) settle(ctx context.Context, sender *request.Sender, line int) {
	if sender == nil {
		r.Status = Built
		return
	}
	commit := r.Commit
	r.Result = sender.Send(ctx, string(js.Stringify(r.single)), line)
	r.Commit = commit
}

func (config Config) replay(ctx context.Context, line string, number int) (done *replay) {
	done = &replay{turn: &Turn{Record: "turn", V: 1, Engine: "go", Line: number, Missing: []string{}, Problems: []string{}, Warnings: []string{}}}
	turn := done.turn
	fail := func(err error) {
		var unsupported *unsupportedError
		if turn.Status = Failed; errors.As(err, &unsupported) {
			turn.Status = Unsupported
		}
		turn.Error = &request.Failure{Message: err.Error()}
	}
	defer func() {
		if cause := recover(); cause != nil {
			fail(fmt.Errorf("panic: %v", cause))
		}
	}()
	in, err := parseInput(line, config.Blobs)
	if in != nil {
		turn.Commit, turn.Op = in.commit, in.op
	}
	if err != nil {
		fail(err)
		return done
	}
	if len(in.lacks) > 0 {
		turn.Status, turn.Missing = Missing, in.lacks
		return done
	}
	if turn.Fresh = config.Fresh; turn.Fresh {
		in.leaveFirstRequest()
	}
	p := newPlayer(in, number)
	err = p.play(ctx)
	done.requests = p.requests
	turn.Requests, turn.End = len(p.requests), p.end
	turn.Rows, turn.Groups = table(p.rows.rows), table(p.rows.groups)
	turn.Missing = append(turn.Missing, p.missing...)
	turn.Problems = append(turn.Problems, p.problems...)
	turn.Warnings = append(turn.Warnings, p.warnings...)
	switch {
	case err != nil:
		fail(err)
	case p.unsupported != "":
		fail(&unsupportedError{p.unsupported})
	case len(p.problems) > 0:
		turn.Status = Mismatch
	case len(p.missing) > 0:
		turn.Status = Missing
	default:
		turn.Status = Replayed
	}
	return done
}

// request notes what the engine wants to send.
func (p *player) request(kind string, step int, route, session any, payload, activations object) {
	key := fmt.Sprintf("%s %d", kind, step)
	p.counts[key]++
	scope := p.in.start.GetScope()
	metadata := js.Obj("topicId", scope.GetTopicId())
	if trigger := scope.GetTrigger(); trigger != "" {
		metadata.Set("trigger", trigger)
	}
	options := js.Obj("user", scope.GetUserId(), "metadata", metadata)
	if !js.Nullish(session) {
		options.Set("sessionId", session)
	}
	if activations != nil {
		options.Set("toolActivationContext", activations)
	}
	single := js.Obj("v", 1.0, "commit", p.in.commit, "op", p.in.op, "seq", float64(len(p.requests)), "step", float64(step), "call", float64(p.counts[key]), "kind", kind,
		"payload", payload, "options", options).Assign(p.in.single)
	if js.Nullish(route) {
		single.Set("missing", []any{"route"})
	} else {
		single.Set("route", route)
	}
	tools, _ := js.AsArray(payload.Get("tools"))
	r := &Request{
		Record: "request", Messages: js.Stringify(payload.Get("messages")), Tools: js.Stringify(append([]any{}, tools...)),
		// It is kept as text: the engine may still change what it is made of.
		single: obj(must(js.Parse(string(js.Stringify(single))))),
	}
	r.Result = request.Result{V: 1, Engine: "go", Line: p.line, Commit: p.in.commit, Op: p.in.op, Seq: int64(len(p.requests)), Step: int64(step), Call: int64(p.counts[key]), Kind: kind, Missing: []string{}}
	p.requests = append(p.requests, r)
}

func must(value any, err error) any {
	if err != nil {
		panic(err)
	}
	return value
}

// routeOf describes the route of the turn the way a recorded call does.
func routeOf(route *agentruntimev1.ModelRoute) any {
	if route.GetApiType() == "" {
		return nil
	}
	parse := func(text string) object {
		value, _ := js.Parse(text)
		if obj(value) == nil {
			return js.Obj()
		}
		return obj(value)
	}
	return js.Obj(
		"provider", modelruntime.RuntimeOf(route.GetProvider(), route.GetApiType()), "routerId", route.GetRouterId(), "channelId", route.GetChannelId(),
		"apiType", route.GetApiType(), "model", route.GetModel(), "options", parse(route.GetOptionsJson()), "rewrites", parse(route.GetRewritesJson()),
	)
}
