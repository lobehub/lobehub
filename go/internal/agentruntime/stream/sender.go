package stream

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"
	"unicode/utf8"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redact"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// mostText keeps a piece of text well below the frame limit of the gateway.
	mostText = 8 << 10
	// mostEvent is the largest event the gateway takes, with some room.
	mostEvent = 1<<20 - 16<<10
	// toolsTime is how often the calls of a reply are sent while they grow:
	// every time all of them.
	toolsTime = 300 * time.Millisecond
	// mostRefusals is how often an event is offered that the gateway refuses.
	mostRefusals = 3
	// mostWaiting is how much one turn may hold back while the gateway is away.
	mostWaiting = 4 << 20
	// growth is how much more is offered at once each time that all of it was
	// taken, after something went wrong with several.
	growth      = 8
	openTime    = 2 * time.Second
	sendTime    = 5 * time.Second
	firstWait   = 250 * time.Millisecond
	longestWait = 15 * time.Second
	// retry is how long the gateway remembers a turn that nobody publishes.
	retry = 10 * time.Minute
)

type kind int

const (
	eventItem kind = iota
	textItem
	reasoningItem
	toolsItem
)

// item is something to send. Neighbouring pieces of a reply become one.
type item struct {
	kind         kind
	id, name     string
	call, answer string
	// relay is the call on the device of the user, if it answers.
	relay        string
	step, offset int
	text         string
	tools        []any
	data         *js.Object
	// at is when the newest of it came. Sending it can take much longer.
	at time.Time
	// body is the finished event. A repeated one has to be the same byte for
	// byte, so that pieces of a reply cannot join it any more.
	body json.RawMessage
	// offered ones are with the gateway, or may be. They are the first of the
	// queue and stay there, unchanged, until it is known.
	offered bool
	// behind is how many waited before the end of a turn when that came.
	behind int
}

func (i *item) ends() bool { return i.name == "agent_runtime_end" }

func (i *item) size() int { return 256 + len(i.text) + len(i.body) }

func eventID(epoch uint64, name string, n uint64) string {
	return fmt.Sprintf("%d-%s-%d", epoch, name, n)
}

// sender passes the events of one turn on, in order.
type sender struct {
	hub   *Hub
	turn  string
	epoch uint64
	scope *agentruntimev1.TurnScope
	// visitor events go through redact.Redact.
	visitor bool

	mu      sync.Mutex
	queue   []*item
	waiting int
	closed  bool
	wake    chan struct{}
	sent    uint64
}

func newSender(h *Hub, l *live) *sender {
	return &sender{hub: h, turn: l.id, epoch: l.epoch, scope: l.start.GetScope(), visitor: l.visitor, wake: make(chan struct{}, 1)}
}

// connect opens a channel for a turn. It asks for the route every time: a start
// does not know it, and the gateway refuses one that it had before.
func (h *Hub) connect(ctx context.Context, turn string, epoch uint64, scope *agentruntimev1.TurnScope) (Conn, error) {
	route, err := h.Route(ctx)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, openTime)
	defer cancel()
	return h.Open(ctx, registration(turn, epoch, scope, route))
}

// registration names a turn to the gateway. The same turn, epoch and route
// always give the same, so that a new connection continues the old one.
func registration(turn string, epoch uint64, scope *agentruntimev1.TurnScope, route *agentruntimev1.GatewayRoute) agentgateway.Init {
	init := agentgateway.Init{
		AgentAuthority: route.GetAgentAuthority(), RouteVersion: route.GetAgentRouteVersion(),
		OperationID: turn, StreamID: fmt.Sprintf("%s:%d", turn, epoch), Epoch: epoch,
	}
	if visitor := scope.GetVisitor(); visitor != nil {
		init.UserID, init.Scope = visitor.GetUserId(), "visitor"
		return init
	}
	init.UserID, init.TopicID, init.AgentID = scope.GetUserId(), scope.GetTopicId(), scope.GetAgentId()
	init.ThreadID, init.GroupID, init.ParentOperationID = scope.GetThreadId(), scope.GetGroupId(), scope.GetParentTurnId()
	return init
}

func (s *sender) push(i *item) {
	if s.hub.Open == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	i.at, i.behind = time.Now(), len(s.queue)
	if i.kind == eventItem && i.body == nil {
		i.body = s.encode(i)
		if len(i.body) > mostEvent {
			i.data = slim(i.data)
			i.body = s.encode(i)
		}
		i.data = nil
	}
	if n := len(s.queue); n > 0 && s.queue[n-1].join(i) {
		s.waiting += len(i.text)
	} else {
		s.queue = append(s.queue, i)
		s.waiting += i.size()
	}
	if s.waiting > mostWaiting {
		s.thin()
	}
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (i *item) join(next *item) bool {
	if i.kind == eventItem || i.kind != next.kind || i.call != next.call || i.body != nil {
		return false
	}
	if i.kind == toolsItem {
		i.tools, i.at = next.tools, next.at
		return true
	}
	if len(i.text)+len(next.text) > mostText {
		return false
	}
	i.text, i.at = i.text+next.text, next.at
	return true
}

// slim is what remains of an event that is too large. Whoever needs the rest
// reads the messages.
func slim(data *js.Object) *js.Object {
	out := js.Obj()
	for key, value := range data.All() {
		if text, ok := value.(string); ok && len(text) > 1<<10 || js.AsObject(value) != nil {
			continue
		}
		if _, ok := js.AsArray(value); !ok {
			out.Set(key, value)
		}
	}
	return out
}

// thin drops the pieces of replies, and the oldest events if that is not
// enough, but nothing that was offered. Whoever watches finds the gap and reads
// the current state.
func (s *sender) thin() {
	kept, offered := s.queue[:0], 0
	s.waiting = 0
	for _, i := range s.queue {
		if i.kind == eventItem || i.offered {
			kept = append(kept, i)
			s.waiting += i.size()
		}
		if i.offered {
			offered++
		}
	}
	from := offered
	for from < len(kept)-1 && s.waiting > mostWaiting/2 {
		s.waiting -= kept[from].size()
		from++
	}
	kept = append(kept[:offered], kept[from:]...)
	clear(s.queue[len(kept):])
	s.queue = kept
}

func (s *sender) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// next are the items to send now, at most as many as told and as the edge takes
// at once. The end is the last one.
func (s *sender) next(most int) (items []*item) {
	s.mu.Lock()
	defer s.mu.Unlock()
	size := 0
	for _, i := range s.queue {
		if len(items) == most {
			break
		}
		if i.body == nil {
			i.body = s.encode(i)
			s.waiting += len(i.body)
		}
		if size += i.size(); size > mostEvent && len(items) > 0 {
			break
		}
		if i.id == "" {
			s.sent++
			i.id = eventID(s.epoch, "e", s.sent)
		}
		i.offered = true
		if items = append(items, i); i.ends() {
			break
		}
	}
	return items
}

// empty reports whether nothing waits, and whether that stays so.
func (s *sender) empty() (empty, over bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.queue) == 0, len(s.queue) == 0 && s.closed
}

func (s *sender) drop(i *item) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.queue) > 0 && s.queue[0] == i {
		s.queue[0] = nil
		s.queue = s.queue[1:]
		s.waiting -= i.size()
	}
}

func (s *sender) encode(i *item) json.RawMessage {
	data, name := i.data, "stream_chunk"
	switch i.kind {
	case eventItem:
		name = i.name
	case textItem:
		data = js.Obj("llmCallId", i.call, "chunkType", "text", "content", i.text, "messageId", i.answer, "textOffset", float64(i.offset))
	case reasoningItem:
		data = js.Obj("llmCallId", i.call, "chunkType", "reasoning", "messageId", i.answer, "reasoning", i.text)
	case toolsItem:
		data = js.Obj("llmCallId", i.call, "chunkType", "tools_calling", "messageId", i.answer, "toolsCalling", i.tools)
	}
	if i.relay != "" && i.kind != eventItem {
		data.Set("relayCallId", i.relay)
	}
	shown := any(data)
	if s.visitor {
		shown = redact.Redact(data)
	}
	return frame(s.turn, i.step, name, shown, i.at.UnixMilli())
}

// run sends until the turn left. It reports whether the end arrived.
//
// Everything that waits goes at once, because the edge can be far away. What
// comes meanwhile waits for the answers, so that text can still gather.
func (s *sender) run() (ended bool) {
	if s.hub.Open == nil {
		for !s.gone() {
			<-s.wake
		}
		return false
	}
	var (
		conn     Conn
		refusals int
		wait     = firstWait
		limit    time.Time
		last     time.Time
		most     = agentgateway.MostTogether
	)
	defer func() {
		if conn != nil {
			_ = conn.Close()
		}
	}()
	// The turn is not here any more. Another worker may show it already, and
	// what is stored can be read.
	late := func() bool {
		if !s.gone() {
			return false
		}
		if limit.IsZero() {
			limit = time.Now().Add(longestWait)
		}
		return time.Now().After(limit)
	}
	for {
		empty, over := s.empty()
		if over {
			return ended
		}
		if empty {
			<-s.wake
			// Let a little text gather.
			if pause := s.gather(); pause > 0 {
				time.Sleep(pause - min(time.Since(last), pause))
			}
			continue
		}
		if late() {
			return ended
		}
		var err error
		if conn == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 2*openTime)
			conn, err = s.hub.connect(ctx, s.turn, s.epoch, s.scope)
			cancel()
			if err != nil {
				conn = nil
			}
		}
		var items []*item
		if err == nil {
			// Not before there is a connection: what is taken cannot grow any more.
			items = s.next(most)
			events := make([]agentgateway.Event, len(items))
			for n, i := range items {
				events[n] = agentgateway.Event{ID: i.id, Body: i.body, End: i.ends()}
			}
			err = conn.Send(context.Background(), sendTime, events, func() bool {
				i := items[0]
				if i.ends() {
					ended = true
					s.hub.Log.Info("the gateway has the end of a turn", observe.OperationID, s.turn,
						"ms", time.Since(i.at).Milliseconds(), "behind", i.behind)
				}
				wait, refusals = firstWait, 0
				s.drop(i)
				items = items[1:]
				return !late()
			})
			last = time.Now()
		}
		switch {
		case err == nil:
			most = min(growth*most, agentgateway.MostTogether)
			continue
		case lost(err):
			s.hub.Log.Info("the gateway has a later state of a turn", observe.OperationID, s.turn, "error", err)
			s.close()
			return ended
		case tooLarge(err):
			// The gateway never saw it.
			s.hub.Log.Warn("an event does not fit into a frame", observe.OperationID, s.turn, "event", items[0].name, "bytes", len(items[0].body))
			s.drop(items[0])
			continue
		case errors.Is(err, agentgateway.ErrRejected) && conn != nil && len(items) == 1:
			// The gateway may take everything else, only not this. After a
			// refusal it closes the connection. Of several, it does not say
			// which one it refused, so that they are offered one by one first.
			if refusals++; refusals >= mostRefusals || len(items[0].body) > mostEvent {
				s.hub.Log.Warn("the gateway refused an event", observe.OperationID, s.turn, "event", items[0].name, "error", err)
				refusals = 0
				s.drop(items[0])
			}
		}
		if conn != nil {
			most = 1
			_ = conn.Close()
			conn = nil
		}
		time.Sleep(wait)
		wait = min(2*wait, longestWait)
	}
}

func (s *sender) gone() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

// gather is how long a piece of a reply may still grow, if only that waits.
func (s *sender) gather() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.closed || len(s.queue) != 1 || s.queue[0].kind == eventItem:
		return 0
	case s.queue[0].kind == toolsItem:
		return max(toolsTime, s.hub.Pause)
	}
	return s.hub.Pause
}

func lost(err error) bool {
	var refusal *agentgateway.Rejection
	return errors.As(err, &refusal) && refusal.Lost()
}

func tooLarge(err error) bool {
	var refusal *agentgateway.Rejection
	return errors.As(err, &refusal) && refusal.Code == agentgateway.TooLarge
}

// split cuts text at a character, so that every piece can be shown.
func split(text string, most int) int {
	if len(text) <= most {
		return len(text)
	}
	for most > 0 && !utf8.RuneStart(text[most]) {
		most--
	}
	return most
}

// Settle makes sure that the gateway knows the end of a turn. The engine asks
// for it once the host has the event, and again until it succeeds.
func (h *Hub) Settle(ctx context.Context, event *agentruntimev1.TurnEvent) error {
	if h.Open == nil || event.GetFinished() == nil || time.Since(time.UnixMilli(event.GetOccurredAtMs())) > retry {
		return nil
	}
	turn := event.GetTurnId()
	h.mu.Lock()
	l := h.turns[turn]
	_, told := h.ended[turn]
	h.mu.Unlock()
	if told {
		return nil
	}
	if l != nil {
		select {
		case <-l.over:
			if l.told {
				return nil
			}
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	conn, err := h.connect(ctx, turn, event.GetEpoch(), event.GetScope())
	if err == nil {
		defer conn.Close()
		id, body := ending(event)
		err = conn.End(ctx, id, body)
	}
	if lost(err) {
		return nil
	}
	return err
}
