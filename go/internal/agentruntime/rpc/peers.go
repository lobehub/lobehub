package rpc

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

const (
	// peerTime is how long another worker may take to show a turn. What is
	// saved is shown instead.
	peerTime = time.Second
	// mostView is the largest view that goes through Redis.
	mostView = 4 << 20
	// mostServed is how many questions one worker answers at once.
	mostServed = 16
)

// Peers asks the worker that runs a turn for its view. The words of a reply
// that is being written are nowhere else.
type Peers struct {
	db         *redis.Client
	deployment string
	worker     string
	views      Views
	log        *slog.Logger

	mu      sync.Mutex
	waiting map[string]chan *agentruntimev1.GetViewResponse
}

type question struct {
	ID    string `json:"id"`
	From  string `json:"from,omitempty"`
	Turn  string `json:"turn,omitempty"`
	Who   string `json:"who,omitempty"`
	After uint64 `json:"after,omitempty"`
	// Reply is set in the answer.
	Reply []byte `json:"reply,omitempty"`
}

func NewPeers(db *redis.Client, deployment, worker string, views Views, log *slog.Logger) *Peers {
	return &Peers{db: db, deployment: deployment, worker: worker, views: views, log: log, waiting: map[string]chan *agentruntimev1.GetViewResponse{}}
}

// channel is where a worker gets questions and answers.
func (p *Peers) channel(worker string) string {
	return redisdb.Views(p.deployment, worker)
}

// Run answers the others until ctx ends.
func (p *Peers) Run(ctx context.Context) {
	sub := p.db.Subscribe(ctx, p.channel(p.worker))
	defer sub.Close()
	defer context.AfterFunc(ctx, func() { sub.Close() })()
	slots := make(chan struct{}, mostServed)
	for {
		message, err := sub.ReceiveMessage(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			_ = pause(ctx, time.Second)
			continue
		}
		q := question{}
		if err = json.Unmarshal([]byte(message.Payload), &q); err != nil {
			p.log.Warn("a question of another worker could not be read", "error", err)
			continue
		}
		if q.From == "" {
			p.answered(&q)
			continue
		}
		select {
		case slots <- struct{}{}:
			go func() {
				defer func() { <-slots }()
				p.answer(ctx, &q)
			}()
		default: // The other shows what is saved.
		}
	}
}

func (p *Peers) answer(ctx context.Context, q *question) {
	view := p.views.Read(q.Turn, q.Who, q.After)
	if view == nil {
		view = &agentruntimev1.GetViewResponse{}
	}
	body, err := proto.Marshal(view)
	if err != nil || len(body) > mostView {
		body = nil
	}
	reply, _ := json.Marshal(question{ID: q.ID, Reply: body})
	ctx, cancel := context.WithTimeout(ctx, peerTime)
	defer cancel()
	if err = p.db.Publish(ctx, p.channel(q.From), reply).Err(); err != nil {
		p.log.Warn("a view could not be sent to another worker", "error", err)
	}
}

func (p *Peers) answered(q *question) {
	p.mu.Lock()
	waiting := p.waiting[q.ID]
	delete(p.waiting, q.ID)
	p.mu.Unlock()
	if waiting == nil {
		return
	}
	view := &agentruntimev1.GetViewResponse{}
	if err := proto.Unmarshal(q.Reply, view); err != nil {
		view = &agentruntimev1.GetViewResponse{}
	}
	waiting <- view
}

// Ask returns nil when the other does not answer or does not run the turn.
func (p *Peers) Ask(ctx context.Context, worker, turn, visibility string, after uint64) *agentruntimev1.GetViewResponse {
	if worker == p.worker {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, peerTime)
	defer cancel()
	q := question{ID: rand.Text(), From: p.worker, Turn: turn, Who: visibility, After: after}
	body, _ := json.Marshal(q)
	reply := make(chan *agentruntimev1.GetViewResponse, 1)
	p.mu.Lock()
	p.waiting[q.ID] = reply
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		delete(p.waiting, q.ID)
		p.mu.Unlock()
	}()
	// The count of receivers says nothing in a cluster, where it leaves out those
	// on other nodes. A worker that is gone is waited for until peerTime.
	if err := p.db.Publish(ctx, p.channel(worker), body).Err(); err != nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return nil
	case view := <-reply:
		if !view.GetFound() {
			return nil
		}
		return view
	}
}
