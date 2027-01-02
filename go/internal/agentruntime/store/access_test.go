package store

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/encoding/protojson"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// The cases were recorded from the check of the TypeScript server, which does not
// exist any more. ACCESS_CASES replaces them with a larger set. It refused an agent in
// the topic of another one, which the previous engine never did: three cases say so now,
// see TestAnAgentMayWorkInTheTopicOfAnother.
func TestAccessMatchesLobeHub(t *testing.T) {
	s := open(t)
	cases, n, passed := recorded(t, "ACCESS_CASES", "testdata/access.jsonl.gz"), 0, 0
	s.exec(t, `INSERT INTO users (id) VALUES ('me'), ('peer'), ('visitor')`)
	s.exec(t, `INSERT INTO rbac_permissions (id, code, name, category, is_active) SELECT c, c, c, 'c', c <> 'ai_model:invoke:owner' FROM unnest(ARRAY[
		'ai_model:invoke:all', 'ai_model:invoke:owner', 'agent:update:all', 'agent:update:owner', 'agent:read:all']) c`)
	tables := []string{
		"workspaces", "workspace_members", "agents", "chat_groups", "chat_groups_agents", "topics", "threads", "agent_shares",
		"resource_permissions", "rbac_roles", "rbac_role_permissions", "rbac_user_roles", "devices",
	}
	for ; cases.More(); n++ {
		var c struct {
			Allowed  bool
			Device   string
			Enrolled []string
			Scope    json.RawMessage
			Tables   map[string][]map[string]any
		}
		check(t, cases.Decode(&c))
		s.exec(t, `DELETE FROM rbac_user_roles`)
		s.fill(t, tables, c.Tables)
		scope := &agentruntimev1.TurnScope{}
		check(t, protojson.Unmarshal(c.Scope, scope))
		reason, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope})
		check(t, err)
		if (reason == nil) != c.Allowed {
			t.Errorf("case %d: allowed = %v, got %v\n%s", n, c.Allowed, reason, dump(c))
		}
		if c.Allowed {
			passed++
		}
		device, found, err := s.Device(t.Context(), scope, c.Device)
		check(t, err)
		owner := device.Owner
		if visitor := scope.GetVisitor(); visitor != nil && !visitor.GetCanUseDevice() {
			// What a visitor may do on a device is up to its caller.
		} else if found != (c.Enrolled != nil) || found && !slices.Equal(c.Enrolled, []string{owner.UserID, owner.WorkspaceID}) {
			t.Errorf("case %d: device is %v, got %v %v", n, c.Enrolled, owner, found)
		}
		if t.Failed() {
			return
		}
	}
	if n < 200 || passed < n/5 || passed > n*4/5 {
		t.Fatalf("%d of %d cases are allowed", passed, n)
	}
}

// recorded opens the cases of a recorder in scripts. A larger set can be named
// in the environment.
func recorded(t *testing.T, env, path string) *json.Decoder {
	if larger := os.Getenv(env); larger != "" {
		path = larger
	}
	file, err := os.Open(path)
	check(t, err)
	t.Cleanup(func() { file.Close() })
	unzipped, err := gzip.NewReader(file)
	check(t, err)
	return json.NewDecoder(unzipped)
}

func (s *Store) fill(t *testing.T, order []string, tables map[string][]map[string]any) {
	for _, table := range order {
		if len(tables[table]) == 0 {
			continue
		}
		var columns []string
		for name := range tables[table][0] {
			columns = append(columns, `"`+name+`"`)
		}
		list := strings.Join(columns, ", ")
		s.exec(t, fmt.Sprintf(`INSERT INTO %s (%s) SELECT %[2]s FROM jsonb_populate_recordset(NULL::%[1]s, $1)`, table, list), tables[table])
	}
}

// The cases were recorded by scripts/record-tool-checks.mts.
func TestToolChecksMatchLobeHub(t *testing.T) {
	s := open(t)
	s.exec(t, `INSERT INTO users (id) VALUES ('me'), ('peer')`)
	tables := []string{"workspaces", "workspace_members", "workspace_user_settings", "agents", "topics", "topic_shares", "user_connectors", "user_connector_tools"}
	cases, n, disabled, refused, needless := recorded(t, "TOOL_CHECK_CASES", "testdata/tool_checks.jsonl.gz"), 0, 0, 0, 0
	for ; cases.More(); n++ {
		var c struct {
			Identifier, Permission, Refusal string
			Binding, Scope                  json.RawMessage
			Tables                          map[string][]map[string]any
		}
		check(t, cases.Decode(&c))
		// The personal ones count for every case.
		s.exec(t, `DELETE FROM user_connectors`)
		s.fill(t, tables, c.Tables)
		scope := &agentruntimev1.TurnScope{}
		check(t, protojson.Unmarshal(c.Scope, scope))
		off, err := s.Disabled(t.Context(), scope, c.Identifier, "runCommand")
		check(t, err)
		if off != (c.Permission == "disabled") {
			t.Fatalf("case %d: the permission is %q, got disabled = %v\n%s", n, c.Permission, off, dump(c))
		}
		if off {
			disabled++
		}
		var began *js.Object
		if len(c.Binding) > 0 {
			value, err := js.Parse(string(c.Binding))
			check(t, err)
			began = js.AsObject(value)
		}
		changed, err := s.Changed(t.Context(), scope, c.Identifier, "laptop", began)
		check(t, err)
		// The other refusals are about the people, whom the engine checks before.
		// The recording read topics without those that name who asked, which a run may use:
		// see TestARunMayAnswerSomeoneElse.
		if c.Refusal != "" && !changed && c.Tables["topics"][0]["sender_id"] == nil {
			reason, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope})
			check(t, err)
			if reason == nil {
				t.Errorf("case %d: refused as %s\n%s", n, c.Refusal, dump(c))
			}
		}
		switch custom := c.Tables["agents"][0]["chat_config"]; {
		case strings.HasSuffix(c.Refusal, "_changed") || strings.HasSuffix(c.Refusal, "_disabled") || c.Refusal == "custom_tool_set":
			refused++
			if !changed {
				t.Fatalf("case %d: refused as %s\n%s", n, c.Refusal, dump(c))
			}
		case c.Refusal == "" && changed && !strings.Contains(dump(custom), "custom"):
			t.Fatalf("case %d: reported for nothing\n%s", n, dump(c))
		case c.Refusal == "" && changed:
			needless++
		}
	}
	if n < 200 || disabled < n/10 || refused < n/10 || needless > n/10 {
		t.Fatalf("of %d cases %d are disabled, %d refused and %d reported for nothing", n, disabled, refused, needless)
	}
}

func dump(value any) string {
	text, _ := json.Marshal(value)
	return string(text)
}

func TestACloudMachineIsToldFromAComputer(t *testing.T) {
	s := open(t)
	s.exec(t, `INSERT INTO users (id) VALUES ('me')`)
	s.exec(t, `INSERT INTO devices (user_id, device_id, identity_source) VALUES ('me', 'mine', 'machine-id'), ('me', 'cloud', 'managed-cloud-device')`)
	for id, managed := range map[string]bool{"mine": false, "cloud": true} {
		device, found, err := s.Device(t.Context(), &agentruntimev1.TurnScope{UserId: "me"}, id)
		if err != nil || !found || device.Managed != managed {
			t.Errorf("%s: %+v, %v, %v", id, device, found, err)
		}
	}
}

// A private agent answers a colleague as its owner, in a topic that names the colleague.
func TestARunMayAnswerSomeoneElse(t *testing.T) {
	s := open(t)
	s.exec(t, `INSERT INTO users (id) VALUES ('me'), ('peer')`)
	s.exec(t, `INSERT INTO workspaces (id, name, slug, primary_owner_id) VALUES ('w', 'w', 'w', 'me')`)
	s.exec(t, `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w', 'me', 'owner')`)
	s.exec(t, `INSERT INTO agents (id, user_id, workspace_id, visibility) VALUES ('a', 'me', 'w', 'private')`)
	s.exec(t, `INSERT INTO topics (id, user_id, workspace_id, agent_id, sender_id) VALUES ('t', 'me', 'w', 'a', 'peer')`)
	scope := &agentruntimev1.TurnScope{UserId: "me", WorkspaceId: given("w"), AgentId: "a", TopicId: "t"}
	if reason, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope}); err != nil || reason != nil {
		t.Errorf("the turn is refused: %v, %v", reason, err)
	}
	if changed, err := s.Changed(t.Context(), scope, "lobe-local-system", "laptop", js.Obj()); err != nil || changed {
		t.Errorf("the tool is refused: %v, %v", changed, err)
	}
}

// The agents of a user may work in the topics of each other. One that was mentioned
// does so in a thread of its own, and one that is told how its task went, in the
// conversation itself.
func TestAnAgentMayWorkInTheTopicOfAnother(t *testing.T) {
	s := open(t)
	s.exec(t, `INSERT INTO users (id) VALUES ('me'), ('peer'), ('visitor')`)
	s.exec(t, `INSERT INTO workspaces (id, name, slug, primary_owner_id) VALUES ('w', 'w', 'w', 'peer')`)
	s.exec(t, `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w', 'me', 'member')`)
	s.exec(t, `INSERT INTO agents (id, user_id, workspace_id, visibility) VALUES ('host', 'me', NULL, 'private'), ('guest', 'me', NULL, 'private'),
		('other', 'me', NULL, 'private'), ('theirs', 'peer', NULL, 'private'),
		('whost', 'peer', 'w', 'public'), ('wguest', 'peer', 'w', 'public'), ('whidden', 'peer', 'w', 'private')`)
	s.exec(t, `INSERT INTO topics (id, user_id, workspace_id, agent_id, sender_id) VALUES ('t', 'me', NULL, 'host', NULL), ('old', 'me', NULL, NULL, NULL),
		('their topic', 'peer', NULL, 'theirs', NULL), ('visited', 'me', NULL, 'host', 'visitor'),
		('wt', 'me', 'w', 'whost', NULL), ('wold', 'me', 'w', NULL, NULL), ('wh', 'me', 'w', 'whidden', NULL)`)
	s.exec(t, `INSERT INTO threads (id, user_id, topic_id, agent_id, type) VALUES ('th', 'me', 't', 'guest', 'isolation')`)
	s.exec(t, `INSERT INTO agent_shares (id, agent_id, visibility) VALUES ('00000000-0000-4000-8000-000000000001', 'host', 'link'),
		('00000000-0000-4000-8000-000000000002', 'guest', 'link')`)
	const (
		noTopic, noAgent = "gone: The topic is no longer available", "gone: The agent is no longer available"
		lost             = "lost: The agent may no longer be used in this workspace"
		unshared         = "quiet: The topic is not one of the agent that is shared"
	)
	for name, c := range map[string]struct {
		agent, topic, thread, share string
		refused                     string
	}{
		"its own topic":                       {agent: "host", topic: "t"},
		"a thread of its own":                 {agent: "guest", topic: "t", thread: "th"},
		"the thread of another":               {agent: "other", topic: "t", thread: "th"},
		"the topic of another":                {agent: "guest", topic: "t"},
		"a topic that names no agent":         {agent: "guest", topic: "old"},
		"the topic of somebody else":          {agent: "guest", topic: "their topic", refused: noTopic},
		"the agent of somebody else":          {agent: "theirs", topic: "t", refused: noAgent},
		"a visitor":                           {agent: "host", topic: "visited", share: "1"},
		"a visitor of another agent":          {agent: "guest", topic: "visited", share: "2", refused: unshared},
		"in a workspace":                      {agent: "wguest", topic: "wt"},
		"no agent in a workspace":             {agent: "wguest", topic: "wold"},
		"of an agent that is hidden from one": {agent: "wguest", topic: "wh", refused: lost},
		"across a workspace":                  {agent: "guest", topic: "wt", refused: noTopic},
	} {
		t.Run(name, func(t *testing.T) {
			scope := &agentruntimev1.TurnScope{AgentId: c.agent, ThreadId: given(c.thread), TopicId: c.topic, UserId: "me"}
			if strings.HasPrefix(c.agent, "w") {
				scope.WorkspaceId = given("w")
			}
			if c.share != "" {
				scope.Visitor = &agentruntimev1.Visitor{UserId: "visitor", ShareId: "00000000-0000-4000-8000-00000000000" + c.share}
			}
			denied, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope})
			check(t, err)
			got := ""
			switch {
			case denied == nil:
			case denied.Quiet:
				got = "quiet: " + denied.Reason
			case denied.Gone:
				got = "gone: " + denied.Reason
			default:
				got = "lost: " + denied.Reason
			}
			if got != c.refused {
				t.Errorf("refused as %q, want %q", got, c.refused)
			}
		})
	}
}

// A conversation that was deleted is told from rights that were lost. The previous
// engine did not find the message to go on from, wherever that had gone.
func TestWhatIsGoneIsNotALostRight(t *testing.T) {
	for name, c := range map[string]struct {
		change    string
		workspace string
		thread    string
		gone      bool
	}{
		"nothing":                             {change: `SELECT 1`},
		"the topic is in the trash":           {change: `UPDATE topics SET is_deleted = true WHERE id = 't'`, gone: true},
		"the topic is deleted for good":       {change: `DELETE FROM topics WHERE id = 't'`, gone: true},
		"the agent is in the trash":           {change: `UPDATE agents SET is_deleted = true WHERE id = 'a'`, gone: true},
		"the thread is deleted":               {change: `DELETE FROM threads WHERE id = 'th'`, thread: "th", gone: true},
		"the topic moved to a workspace":      {change: `UPDATE topics SET workspace_id = 'w' WHERE id = 't'`, gone: true},
		"the topic of a workspace is deleted": {change: `DELETE FROM topics WHERE id = 'wt'`, workspace: "w", gone: true},
		"the user left the workspace":         {change: `DELETE FROM workspace_members WHERE user_id = 'me'`, workspace: "w"},
	} {
		t.Run(name, func(t *testing.T) {
			s := open(t)
			s.exec(t, `INSERT INTO users (id) VALUES ('me'), ('peer')`)
			s.exec(t, `INSERT INTO workspaces (id, name, slug, primary_owner_id) VALUES ('w', 'w', 'w', 'peer')`)
			s.exec(t, `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w', 'me', 'member')`)
			s.exec(t, `INSERT INTO agents (id, user_id, workspace_id, visibility) VALUES ('a', 'me', NULL, 'private'), ('wa', 'peer', 'w', 'public')`)
			s.exec(t, `INSERT INTO topics (id, user_id, workspace_id, agent_id) VALUES ('t', 'me', NULL, 'a'), ('wt', 'me', 'w', 'wa')`)
			s.exec(t, `INSERT INTO threads (id, user_id, topic_id, agent_id, type) VALUES ('th', 'me', 't', 'a', 'continuation')`)
			scope := &agentruntimev1.TurnScope{UserId: "me", AgentId: "a", TopicId: "t", ThreadId: given(c.thread)}
			if c.workspace != "" {
				scope.WorkspaceId, scope.AgentId, scope.TopicId = &c.workspace, "wa", "wt"
			}
			allowed := func() *Denied {
				denied, err := s.Allowed(t.Context(), &agentruntimev1.StartRequest{Scope: scope})
				check(t, err)
				return denied
			}
			if denied := allowed(); denied != nil {
				t.Fatalf("refused before: %+v", denied)
			}
			s.exec(t, c.change)
			switch denied := allowed(); {
			case name == "nothing":
				if denied != nil {
					t.Errorf("refused: %+v", denied)
				}
			case denied == nil:
				t.Error("the turn goes on")
			case denied.Gone != c.gone || denied.Quiet:
				t.Errorf("got %+v", denied)
			}
		})
	}
}
