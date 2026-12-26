package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"

	"github.com/redis/go-redis/v9"
)

// The bounded discovery index can outlive a turn's cache. Scrapes only
// request the state strings, never each turn's identity or replay payload.
func (c *cluster) counts(parent context.Context) (uint64, uint64, error) {
	ctx, stop := context.WithTimeout(parent, cacheDeadline)
	defer stop()
	ids, err := c.db.ZRevRange(ctx, c.prefix+"operations", 0, maxOperations-1).Result()
	if err != nil {
		return 0, 0, err
	}
	states := make([]*redis.StringCmd, len(ids))
	_, err = c.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, id := range ids {
			states[i] = p.HGet(ctx, c.prefix+"view:{"+fingerprint(id)+"}", "status")
		}
		return nil
	})
	if err != nil && !errors.Is(err, redis.Nil) {
		return 0, 0, err
	}
	var retained, running uint64
	for _, state := range states {
		status, err := state.Result()
		if errors.Is(err, redis.Nil) {
			continue
		}
		if err != nil {
			return 0, 0, err
		}
		retained++
		if status == "running" {
			running++
		}
	}
	return retained, running, nil
}

// The discovery index is not authoritative. Each row is confirmed against its
// own hash tag. DC never receives a Redis address, publisher key or raw ticket.
func (s *Server) clusterOperations(parent context.Context, id string) ([]opInfo, error) {
	ctx, stop := context.WithTimeout(parent, cacheDeadline)
	defer stop()
	c := s.cluster
	ids := []string{id}
	if id == "" {
		var err error
		ids, err = c.db.ZRevRange(ctx, c.prefix+"operations", 0, maxOperations-1).Result()
		if err != nil {
			return nil, err
		}
	}
	rows := make([]*redis.SliceCmd, len(ids))
	_, err := c.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, id := range ids {
			key := c.prefix + "view:{" + fingerprint(id) + "}"
			rows[i] = p.HMGet(ctx, key, "init", "status", "publisher", "seq:owner", "seq:visitor")
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	result := make([]opInfo, 0, len(rows))
	for i, row := range rows {
		values := row.Val()
		raw, ok := values[0].(string)
		var init Init
		if !ok || json.Unmarshal([]byte(raw), &init) != nil || init.OperationID != ids[i] {
			continue
		}
		status, _ := values[1].(string)
		seq, _ := values[3].(string)
		if init.Scope == "visitor" {
			seq, _ = values[4].(string)
		}
		count, _ := strconv.ParseUint(seq, 10, 53)
		if status != "running" {
			count += 2
		}
		result = append(result, opInfo{OperationID: init.OperationID, UserID: init.UserID, AgentID: init.AgentID, TopicID: init.TopicID,
			Epoch: init.Epoch, Status: status, Publishing: values[2] != nil, LastEventID: strconv.FormatUint(count, 10)})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].OperationID < result[j].OperationID })
	s.mu.Lock()
	for i := range result {
		result[i].Subscribers = len(s.subscribers[result[i].OperationID])
	}
	s.mu.Unlock()
	return result, nil
}

func (s *Server) clusterEvents(w http.ResponseWriter, r *http.Request, cursor uint64) {
	id := r.PathValue("id")
	snap, err := s.cluster.read(r.Context(), id, "owner", cursor, nil)
	if err == nil && snap != nil && snap.Scope == "visitor" {
		snap, err = s.cluster.read(r.Context(), id, "visitor", cursor, nil)
	}
	if err != nil {
		http.Error(w, "gateway unavailable", 503)
		return
	}
	if snap == nil {
		http.NotFound(w, r)
		return
	}
	frames, gap := snap.since(cursor)
	events := make([]json.RawMessage, len(frames))
	for i, raw := range frames {
		events[i] = raw
	}
	reply(w, map[string]any{"events": events, "gap": gap, "lastEventId": strconv.FormatUint(snap.seq, 10), "status": snap.status})
}
