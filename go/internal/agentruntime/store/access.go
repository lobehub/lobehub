package store

import (
	"context"
	"errors"
	"log/slog"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// Denied says why a turn may not go on.
type Denied struct {
	// Reason says what is missing. Where Gone is set only the log has it: people read
	// what the previous engine said.
	Reason string
	// Gone is set when the agent or the conversation was deleted. Nobody lost a right
	// then, and the previous engine did not find the message to go on from.
	Gone bool
	// Quiet is set when the turn ends as if somebody had stopped it, without an
	// error. The previous engine did so once a share or an account was closed.
	Quiet bool
}

// Allowed reports why the people of a turn may no longer use it, or nothing. The
// rules are those of LobeHub Server when a turn starts, and for every step that of
// `AgentShareModel.isRunStillAuthorized`.
func (s *Store) Allowed(ctx context.Context, start *agentruntimev1.StartRequest) (*Denied, error) {
	scope := start.GetScope()
	denied, err := s.refusal(ctx, scope)
	if err != nil {
		return nil, err
	}
	if denied != nil {
		denied.Quiet = scope.GetVisitor() != nil
	}
	return denied, nil
}

func (s *Store) refusal(ctx context.Context, scope *agentruntimev1.TurnScope) (*Denied, error) {
	q := db.New(s.pool)
	ask := db.ReadAccessParams{
		AgentID: scope.GetAgentId(), TopicID: scope.GetTopicId(), Child: scope.GetParentTurnId() != "",
		WorkspaceID: given(scope.GetWorkspaceId()), UserID: scope.GetUserId(), ThreadID: given(scope.GetThreadId()),
	}
	if visitor := scope.GetVisitor(); visitor != nil {
		ask.VisitorID, ask.ShareID = &visitor.UserId, &visitor.ShareId
	}
	access, err := q.ReadAccess(ctx, ask)
	switch {
	case err != nil:
		return nil, err
	case !access.Topic:
		return &Denied{Reason: "The topic is no longer available", Gone: true}, nil
	case !access.Agent:
		return &Denied{Reason: "The agent is no longer available", Gone: true}, nil
	case !access.Paired:
		return &Denied{Reason: "The topic is not one of the agent that is shared", Gone: true}, nil
	case !access.Thread:
		return &Denied{Reason: "The thread is no longer available", Gone: true}, nil
	}
	if visitor := scope.GetVisitor(); visitor != nil {
		if admitted, err := s.admits(ctx, access.Share, visitor); err != nil {
			return nil, err
		} else if !admitted {
			return &Denied{Reason: "The agent is no longer shared"}, nil
		}
	}
	if ask.WorkspaceID == nil {
		return nil, nil
	}
	resources, err := q.ReadWorkspaceAccess(ctx, db.ReadWorkspaceAccessParams{
		WorkspaceID: ask.WorkspaceID, UserID: ask.UserID, AgentID: ask.AgentID, Child: ask.Child,
		TopicID: ask.TopicID, GroupID: given(scope.GetGroupId()),
	})
	if err != nil {
		return nil, err
	}
	if !slices.ContainsFunc(resources, func(r db.ReadWorkspaceAccessRow) bool { return !usable(r) }) {
		return nil, nil
	}
	return &Denied{Reason: "The agent may no longer be used in this workspace"}, nil
}

// admits follows `AgentShareModel.admitsRun`. Share is what ReadAccess found.
func (s *Store) admits(ctx context.Context, share string, visitor *agentruntimev1.Visitor) (bool, error) {
	switch share {
	case "creator", "link":
		return true, nil
	case "card":
	default:
		return false, nil
	}
	granted, err := db.New(s.pool).ReadShareGrant(ctx, db.ReadShareGrantParams{ShareID: visitor.GetShareId(), VisitorID: visitor.GetUserId()})
	if missesRight(err) {
		s.lacks.grants.Do(func() {
			slog.Error("runs of `card` shares are stopped: this account may not read agent_share_grants, see grants.sql")
		})
		return false, nil
	}
	return granted, err
}

// OwnerDenied reports that the account a turn runs as may not be used, or nothing.
// The rule is that of `isRunOwnerBanned`. A turn goes on when nobody knows.
func (s *Store) OwnerDenied(ctx context.Context, start *agentruntimev1.StartRequest) *Denied {
	banned, err := db.New(s.pool).ReadBan(ctx, start.GetScope().GetUserId())
	switch {
	case missesRight(err):
		s.lacks.bans.Do(func() {
			slog.Warn("runs do not follow the status of their account: this one may not read it in users, see grants.sql")
		})
	case err != nil && ctx.Err() == nil:
		slog.Warn("the status of the account of a run could not be read", "error", Loggable(err))
	}
	if err != nil || !banned {
		return nil
	}
	return &Denied{Reason: "The account of the owner is not active", Quiet: true}
}

// missesRight reports a statement that this account may not run.
func missesRight(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "42501"
}

// usable follows `canPerformResourceAction` for the action `use`.
func usable(r db.ReadWorkspaceAccessRow) bool {
	may := func(code string) bool { return slices.Contains(r.Codes, code) }
	curates := r.Role == "owner" || r.Role == "admin"
	invokes := curates || r.Role == "member" || may("ai_model:invoke:all") || may("ai_model:invoke:owner")
	switch {
	case !r.Visible || r.Role == "" || !invokes:
		return false
	case r.Creator || curates || may("agent:update:all"):
		return true
	case r.Level == "":
		// Agents and groups are open to all members unless somebody said otherwise.
		return true
	}
	return enough(r.Level) || enough(r.Granted)
}

func enough(level string) bool { return level == "use" || level == "edit" }

// Enrollment is whose device it is. A workspace is only set for a device that
// was added to it.
type Enrollment struct{ UserID, WorkspaceID string }

// Device is what a call needs to know of a device.
type Device struct {
	Owner Enrollment
	// Managed is set for a cloud machine that LobeHub runs for its owner.
	Managed bool
}

// Device finds the device a turn works on. It is false when its owner may not
// use it any more. What a visitor may do there is not known here.
func (s *Store) Device(ctx context.Context, scope *agentruntimev1.TurnScope, id string) (Device, bool, error) {
	row, err := db.New(s.pool).ReadDevice(ctx, db.ReadDeviceParams{
		DeviceID: id, UserID: scope.GetUserId(), WorkspaceID: given(scope.GetWorkspaceId()),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Device{}, false, nil
	}
	if err != nil {
		return Device{}, false, err
	}
	device := Device{Owner: Enrollment{UserID: row.UserID}, Managed: row.IdentitySource == "managed-cloud-device"}
	if row.WorkspaceID != nil {
		device.Owner.WorkspaceID = *row.WorkspaceID
	}
	return device, true, nil
}

func given(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

// Disabled reports whether the user turned off an API of a builtin tool, as
// `getConnectorToolPermission` does. Opening the settings of a builtin tool
// makes a connector for it. Whether an API needs approval is up to its
// manifest: LobeHub does not apply that setting to builtin tools.
func (s *Store) Disabled(ctx context.Context, scope *agentruntimev1.TurnScope, identifier, api string) (bool, error) {
	names := []string{CurrentTool(identifier)}
	if names[0] == ComputerUse {
		names = append(names, FormerComputerUse)
	}
	var best *db.ReadConnectorsRow
	for _, name := range names {
		rows, err := db.New(s.pool).ReadConnectors(ctx, db.ReadConnectorsParams{
			AgentID: scope.GetAgentId(), TopicID: scope.GetTopicId(), UserID: scope.GetUserId(), WorkspaceID: given(scope.GetWorkspaceId()),
			Identifier: name, ApiName: api,
		})
		if err != nil {
			return false, err
		}
		if len(rows) == 0 {
			continue
		}
		picked := rows[0]
		if name == identifier && !picked.Bound {
			// Connectors of the user carry a longer name, so this one is the shared
			// MCP server if there is any.
			if at := slices.IndexFunc(rows, func(r db.ReadConnectorsRow) bool { return !r.Own }); at >= 0 && rows[at].Callable {
				picked = rows[at]
			}
		}
		// A server of just this name comes before what a tool was called.
		if best == nil || name == identifier && picked.Callable {
			best = &picked
		}
	}
	return best != nil && best.Permission == "disabled", nil
}

// Computer Use has another name than before. Agents, connectors and calls keep
// the one they were made with, and devices only know the former.
const (
	ComputerUse       = "builtin-computer-use"
	FormerComputerUse = "lobe-computer-use"
)

// CurrentTool is what a device tool is called now, like
// `normalizeBuiltinToolIdentifier`.
func CurrentTool(identifier string) string {
	if identifier == FormerComputerUse {
		return ComputerUse
	}
	return identifier
}

// Changed reports whether LobeHub may refuse a builtin device tool that it gave
// to the run: since the start the user can have turned the tool off, moved the
// conversation to another device or taken the devices away. Began is the
// `executionBinding` of the start, and device where the run works. The rules
// are those of `assertToolDispatchPolicy`. Which tools a run was granted beyond
// its agent's is not known here, so a custom set may be reported for nothing.
func (s *Store) Changed(ctx context.Context, scope *agentruntimev1.TurnScope, identifier, device string, began *js.Object) (bool, error) {
	row, err := db.New(s.pool).ReadToolPolicy(ctx, db.ReadToolPolicyParams{
		AgentID: scope.GetAgentId(), TopicID: scope.GetTopicId(), UserID: scope.GetUserId(), WorkspaceID: given(scope.GetWorkspaceId()),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	parse := func(raw []byte) any {
		value, _ := js.Parse(string(raw))
		return value
	}
	listed := false
	plugins, _ := js.AsArray(parse(row.Plugins))
	is := func(name any) bool { return CurrentTool(js.AsString(name)) == CurrentTool(identifier) }
	for _, entry := range plugins {
		if is(entry) {
			listed = true
		} else if o := js.AsObject(entry); is(o.Get("identifier")) {
			if o.Get("mode") == "disabled" {
				return true, nil
			}
			listed = true
		}
	}
	if row.ToolMode == "custom" && !listed {
		return true, nil
	}
	agency, own := js.AsObject(parse(row.AgencyConfig)), js.AsObject(parse(row.Override))
	target, bound := agency.Get("executionTarget"), agency.Get("boundDeviceId")
	// In a public agent only the choice for oneself counts, and an admin can
	// rule that out.
	if row.Visibility == "private" || own.Get("scope") == "self" && own.Has("executionTarget") && agency.Get("executionTargetSelectionPolicy") != "fixed" {
		if own.Has("executionTarget") {
			target = own.Get("executionTarget")
		}
		if own.Has("boundDeviceId") {
			bound = own.Get("boundDeviceId")
		}
	}
	if target == "none" && began.Has("executionTarget") && began.Get("executionTarget") != "none" {
		return true, nil
	}
	if row.Pinned != "" {
		bound = row.Pinned
	}
	from, to := js.AsString(js.Coalesce(began.Get("topicDeviceId"), began.Get("agentDeviceId"))), js.AsString(bound)
	return began != nil && from != to && to != device, nil
}
