package store

import (
	"encoding/json"
	"os"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
)

const (
	runShare   = "00000000-0000-4000-8000-000000000001"
	otherShare = "00000000-0000-4000-8000-000000000002"
)

type runChecks struct {
	Shares []struct {
		Name, Visibility, Visitor, Grant, GrantedTo string
		AgentDeleted, Allowed, Replaced             bool
	}
	Owners []struct {
		Name             string
		Banned, Allowed  bool
		ExpiresInSeconds *int
	}
}

// The previous engine is checked against the same cases.
func readRunChecks(t *testing.T) (cases runChecks) {
	t.Helper()
	raw, err := os.ReadFile("../../../../apps/server/src/modules/AgentRuntime/__tests__/bothEngines/access/runChecks.json")
	check(t, err)
	check(t, json.Unmarshal(raw, &cases))
	if len(cases.Shares) == 0 || len(cases.Owners) == 0 {
		t.Fatal("there are no cases")
	}
	return cases
}

func (s *Store) shareAgent(t *testing.T) {
	t.Helper()
	s.exec(t, `INSERT INTO users (id) VALUES ('creator'), ('visitor'), ('other')`)
	s.exec(t, `INSERT INTO agents (id, user_id) VALUES ('a', 'creator')`)
	s.exec(t, `INSERT INTO topics (id, user_id, agent_id, sender_id) SELECT v, 'creator', 'a', v FROM unnest(ARRAY['creator', 'visitor']) v`)
}

func visitorScope(visitor string) *agentruntimev1.TurnScope {
	return &agentruntimev1.TurnScope{UserId: "creator", AgentId: "a", TopicId: visitor, Visitor: &agentruntimev1.Visitor{UserId: visitor, ShareId: runShare}}
}

func TestVisitorRunsFollowTheShare(t *testing.T) {
	s := open(t)
	s.shareAgent(t)
	for _, c := range readRunChecks(t).Shares {
		t.Run(c.Name, func(t *testing.T) {
			s.exec(t, `DELETE FROM agent_shares`)
			s.exec(t, `UPDATE agents SET is_deleted = $1`, c.AgentDeleted)
			id := runShare
			if c.Replaced {
				id = otherShare
			}
			if c.Visibility != "" {
				s.exec(t, `INSERT INTO agent_shares (id, agent_id, visibility) VALUES ($1, 'a', $2)`, id, c.Visibility)
			}
			if c.Grant != "" {
				s.exec(t, `INSERT INTO agent_share_grants (share_id, user_id, source, revoked_at)
					VALUES ($1, coalesce(nullif($2, ''), 'visitor'), '{"type":"card"}', CASE WHEN $3 = 'revoked' THEN now() END)`, id, c.GrantedTo, c.Grant)
			}
			visitor := c.Visitor
			if visitor == "" {
				visitor = "visitor"
			}
			denied, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: visitorScope(visitor)})
			check(t, err)
			if (denied == nil) != c.Allowed {
				t.Errorf("allowed = %v, got %v", c.Allowed, denied)
			} else if denied != nil && !denied.Quiet {
				t.Error("the run ends with an error")
			}
		})
	}
}

func TestRunsFollowTheAccountOfTheirOwner(t *testing.T) {
	s := open(t)
	s.shareAgent(t)
	for _, c := range readRunChecks(t).Owners {
		t.Run(c.Name, func(t *testing.T) {
			s.exec(t, `UPDATE users SET banned = $1, ban_expires = now() + make_interval(secs => $2) WHERE id = 'creator'`, c.Banned, c.ExpiresInSeconds)
			denied := s.OwnerDenied(t.Context(), &agentruntimev1.StartRequest{Scope: &agentruntimev1.TurnScope{UserId: "creator"}})
			if (denied == nil) != c.Allowed {
				t.Errorf("allowed = %v, got %v", c.Allowed, denied)
			} else if denied != nil && !denied.Quiet {
				t.Error("the run ends with an error")
			}
		})
	}
}

// A sub-agent works for the agent that the visitor was let in to.
func TestSubAgentsFollowTheShareOfTheirCaller(t *testing.T) {
	s := open(t)
	s.shareAgent(t)
	s.exec(t, `INSERT INTO agents (id, user_id) VALUES ('helper', 'creator')`)
	s.exec(t, `INSERT INTO agent_shares (id, agent_id, visibility) VALUES ($1, 'a', 'link')`, runShare)
	scope := visitorScope("visitor")
	scope.AgentId, scope.ParentTurnId = "helper", new("parent")
	denied, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope})
	check(t, err)
	if denied != nil {
		t.Error(denied.Reason)
	}
	s.exec(t, `UPDATE agent_shares SET visibility = 'private'`)
	denied, err = s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope})
	check(t, err)
	if denied == nil || !denied.Quiet {
		t.Error("the sub-agent goes on", denied)
	}
}

// Whoever runs LobeHub may update it before the account of the workers gets its new
// rights. Only what needs a right may notice.
func TestRunsWithoutTheNewRights(t *testing.T) {
	s := open(t)
	s.shareAgent(t)
	s.exec(t, `INSERT INTO agent_shares (id, agent_id, visibility) VALUES ($1, 'a', 'link')`, runShare)
	s.exec(t, `INSERT INTO agent_share_grants (share_id, user_id, source) VALUES ($1, 'visitor', '{"type":"card"}')`, runShare)
	s.exec(t, `UPDATE users SET banned = true WHERE id = 'creator'`)
	s.exec(t, `REVOKE SELECT (share_id, user_id, revoked_at) ON agent_share_grants FROM lobehub_agent_runtime`)
	s.exec(t, `REVOKE SELECT (id, banned, ban_expires) ON users FROM lobehub_agent_runtime`)
	allowed := func(name string, scope *agentruntimev1.TurnScope, want bool) {
		t.Helper()
		denied, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope})
		check(t, err)
		if (denied == nil) != want {
			t.Errorf("%s: allowed = %v, got %v", name, want, denied)
		}
		if denied = s.OwnerDenied(t.Context(), &agentruntimev1.StartRequest{Scope: scope}); denied != nil {
			t.Error(name, denied.Reason)
		}
	}
	allowed("a link share", visitorScope("visitor"), true)
	s.exec(t, `UPDATE agent_shares SET visibility = 'card'`)
	allowed("a card share", visitorScope("visitor"), false)
	allowed("a card share, tried by the creator", visitorScope("creator"), true)
	s.exec(t, `UPDATE topics SET sender_id = NULL WHERE id = 'creator'`)
	allowed("the owner", &agentruntimev1.TurnScope{UserId: "creator", AgentId: "a", TopicId: "creator"}, true)
}
