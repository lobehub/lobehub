package store

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// sourceQueries is how many statements run at once for one request. The
	// turns of a worker share its connections.
	sourceQueries = 2
	// lackTime is how long a right that is missing is not tried again. Every
	// attempt would be an error in the log of the database, and nothing is sent
	// without the answer. So it is short: somebody may be repairing it.
	lackTime = 10 * time.Second
)

var memoryTypes = []string{"activities", "contexts", "identities", "preferences"}

// Reader is who a conversation reads its sources as.
type Reader struct {
	UserID, WorkspaceID string
	// AgentID is the agent whose documents the conversation has, empty without
	// one.
	AgentID string
	TopicID string
	// Visitor is set when somebody else talks to an agent that the user shares.
	Visitor *Visitor
}

// Visitor of a shared agent.
type Visitor struct {
	UserID, ShareID string
	// AgentID is the agent that is shared.
	AgentID string
	// ReadsMemory is set when the visitor may know the memory of the owner.
	ReadsMemory bool
}

// workspace is nil in the personal space. Space around an ID does not count
// where rows are looked up, as in `normalizeWorkspaceId`.
func (r Reader) workspace() *string { return given(js.Trim(r.WorkspaceID)) }

// scope are the values that files and documents of a visitor have.
func (r Reader) scope() (share *string, visitor string) {
	if r.Visitor == nil {
		return nil, ""
	}
	return &r.Visitor.ShareID, r.Visitor.UserID
}

// Judgement is what became of sources. One that is in neither list may still be
// read.
type Judgement struct {
	// Lost may no longer be read.
	Lost []string
	// Open are those the database did not tell about. They are neither readable
	// nor lost.
	Open []string
	// Err is why some are open. It is one that can pass only when all of them can.
	Err error
	// Strange are the kinds of sources that have no rule here. They are lost, as
	// for LobeHub Server.
	Strange []string
}

// What decides about a document, library, agent or group, apart from the member.
type resource struct {
	mine, private bool
	// level is what every member may do, granted what this one may in addition.
	level, granted string
}

// JudgeSources finds out which sources a turn may no longer read. It follows
// `revokedContextSources`. The answer has the order of the question.
func (s *Store) JudgeSources(ctx context.Context, by Reader, sources []string) Judgement {
	j := &judge{Store: s, by: by, workspace: by.workspace(), ids: map[string][]string{}, answers: map[string]map[string]answer{}}
	j.share, j.visitor = by.scope()
	seen := map[string]bool{}
	for _, source := range sources {
		kind, id, named := kindOf(source)
		// LobeHub Server looks up documents by the whole prefix, and everything else
		// by its kind.
		if !seen[source] && (named || kind != "document") && isText(id) {
			seen[source] = true
			j.ids[kind] = append(j.ids[kind], id)
		}
	}
	j.judge(ctx)

	out := Judgement{Err: j.err}
	strange := map[string]bool{}
	for _, source := range sources {
		switch j.about(source) {
		case lost:
			out.Lost = append(out.Lost, source)
		case unknown:
			out.Open = append(out.Open, source)
		case unheard:
			out.Lost = append(out.Lost, source)
			if kind := strangeKind(source); !strange[kind] {
				strange[kind] = true
				out.Strange = append(out.Strange, kind)
			}
		}
	}
	return out
}

// kindOf splits a source like LobeHub Server. Nobody writes one without a colon.
// Its kind would be all but the last character.
func kindOf(source string) (kind, id string, named bool) {
	if kind, id, named = strings.Cut(source, ":"); !named {
		return js.Slice(source, 0, -1), source, false
	}
	return kind, id, true
}

// isText reports whether the database can have this ID. A model can write any
// text as the ID of what it reads. A query with one that is no text would fail,
// for all the other sources too, and however often it is asked.
func isText(id string) bool { return utf8.ValidString(id) && !strings.Contains(id, "\x00") }

var plainKind = regexp.MustCompile(`^[A-Za-z]{1,20}(-[A-Za-z]{1,20}){0,3}$`)

// strangeKind is the kind of a source for a log, and never a part of its ID.
func strangeKind(source string) string {
	kind, id, named := strings.Cut(source, ":")
	switch memory, _, typed := strings.Cut(id, ":"); {
	case !named:
		return "(none)"
	case !plainKind.MatchString(kind):
		return "(malformed)"
	case kind != "memory":
		return kind
	case typed && plainKind.MatchString(memory):
		return "memory:" + memory
	}
	return "memory:(none)"
}

// answer about a source. Without one nobody knows.
type answer int

const (
	unknown answer = iota
	readable
	lost
	// unheard is a kind without a rule.
	unheard
)

func readableIf(may bool) answer {
	if may {
		return readable
	}
	return lost
}

type judge struct {
	*Store
	by        Reader
	workspace *string
	// share and visitor are what files and documents of a visitor are marked
	// with. Share is nil without a visitor.
	share   *string
	visitor string
	// ids are the sources without their kinds, each once.
	ids map[string][]string

	mu      sync.Mutex
	answers map[string]map[string]answer
	err     error
}

func (j *judge) about(source string) answer {
	kind, id, named := kindOf(source)
	remembers := j.by.Visitor == nil || j.by.Visitor.ReadsMemory
	switch kind {
	case "skill", "tool":
		// The engine compares them with what the request offers.
		return readable
	case "unverified-memory":
		return readableIf(id != "" && remembers)
	case "memory":
		if !ofMemory(id) {
			return unheard
		}
		if !remembers {
			return lost
		}
	case "memory-persona":
		if !remembers {
			return lost
		}
	case "document":
		if !named && !slices.Contains(j.ids[kind], id) {
			return readable
		}
	case "document-read", "file", "goal", "knowledgeBase", "project", "task", "topic":
	default:
		return unheard
	}
	if !isText(id) {
		return lost
	}
	return j.answers[kind][id]
}

// ofMemory reports whether the ID of a memory begins with a type that is known.
func ofMemory(id string) bool {
	kind, _, ok := strings.Cut(id, ":")
	return ok && slices.Contains(memoryTypes, kind)
}

// judge reads what it has to, every kind by itself.
func (j *judge) judge(ctx context.Context) {
	q := db.New(j.pool)
	var work []func()
	read := func(kind string, run func() error) {
		work = append(work, func() { j.failed(j.readSources(ctx, kind, run)) })
	}

	bindings, documents := partition(j.ids["document"], isUUID)
	switch {
	case j.by.AgentID == "":
		// A conversation without an agent has no documents.
		_ = j.settle("document", j.ids["document"], nil, true, nil)
		_ = j.settle("document-read", j.ids["document-read"], nil, true, nil)
		delete(j.ids, "document-read")
	case len(j.ids["document"]) > 0:
		read("document", func() error {
			gone, err := q.ReadLostBindings(ctx, db.ReadLostBindingsParams{
				Bindings: bindings, Documents: documents, AgentID: j.by.AgentID, UserID: j.by.UserID, WorkspaceID: j.workspace,
				ShareID: j.share, VisitorID: j.visitor, TopicID: j.by.TopicID,
			})
			return j.settle("document", j.ids["document"], gone, false, err)
		})
	}
	if ids := j.ids["project"]; len(ids) > 0 {
		read("project", func() error {
			may, err := q.ReadReadableProjects(ctx, db.ReadReadableProjectsParams{Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace})
			return j.settle("project", ids, may, true, err)
		})
	}
	if ids := j.ids["task"]; len(ids) > 0 {
		read("task", func() error {
			may, err := q.ReadReadableTasks(ctx, db.ReadReadableTasksParams{Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace})
			return j.settle("task", ids, may, true, err)
		})
	}
	remembers := j.by.Visitor == nil || j.by.Visitor.ReadsMemory
	if memories, _ := partition(j.ids["memory"], ofMemory); len(memories) > 0 && remembers {
		of := func(kind string) []string {
			out := []string{}
			for _, id := range memories {
				if own, ok := strings.CutPrefix(id, kind+":"); ok {
					out = append(out, own)
				}
			}
			return out
		}
		read("memory", func() error {
			may, err := q.ReadReadableMemories(ctx, db.ReadReadableMemoriesParams{
				UserID: &j.by.UserID, Activities: of("activities"), Contexts: of("contexts"), Identities: of("identities"), Preferences: of("preferences"),
			})
			return j.settle("memory", memories, may, true, err)
		})
	}
	if all := j.ids["memory-persona"]; len(all) > 0 && remembers {
		hashes, ids := partition(all, isTextHash)
		read("memory-persona", func() error {
			may, err := q.ReadReadablePersonas(ctx, db.ReadReadablePersonasParams{Ids: ids, Hashes: hashes, UserID: &j.by.UserID})
			return j.settle("memory-persona", all, may, true, err)
		})
	}
	if ids := j.ids["goal"]; len(ids) > 0 {
		read("goal", func() error {
			may, err := q.ReadReadableGoals(ctx, db.ReadReadableGoalsParams{Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace})
			return j.settle("goal", ids, may, true, err)
		})
	}

	// What tools have shown is a document of the agent, one of a library, or a
	// file. Only the answers together tell which.
	shownBindings, shown := partition(j.ids["document-read"], isUUID)
	// An ID in other letters is the ID of no binding here, unlike above.
	shownBindings, odd := partition(shownBindings, func(id string) bool { return strings.ToLower(id) == id })
	_ = j.settle("document-read", odd, nil, true, nil)
	if len(shownBindings) > 0 {
		read("document-read", func() error {
			gone, err := q.ReadLostBindings(ctx, db.ReadLostBindingsParams{
				Bindings: shownBindings, Documents: []string{}, Live: true, AgentID: j.by.AgentID, UserID: j.by.UserID, WorkspaceID: j.workspace,
				ShareID: j.share, VisitorID: j.visitor, TopicID: j.by.TopicID,
			})
			return j.settle("document-read", shownBindings, gone, false, err)
		})
	}
	var reads []db.ReadDocumentReadsRow
	if len(shown) > 0 {
		read("document-read", func() (err error) {
			reads, err = q.ReadDocumentReads(ctx, db.ReadDocumentReadsParams{
				Ids: shown, AgentID: j.by.AgentID, UserID: j.by.UserID, WorkspaceID: j.workspace,
				ShareID: j.share, VisitorID: j.visitor, TopicID: j.by.TopicID,
			})
			return err
		})
	}
	var files map[string]bool
	if ids := slices.Concat(j.ids["file"], shown); len(ids) > 0 {
		read("file", func() error {
			may, err := q.ReadReadableFiles(ctx, db.ReadReadableFilesParams{
				Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace, ShareID: j.share, VisitorID: j.visitor,
			})
			if err != nil {
				return err
			}
			files = setOf(may)
			return j.settle("file", j.ids["file"], may, true, nil)
		})
	}
	var libraries []db.ReadLibrariesRow
	librariesRead := false
	if ids := j.ids["knowledgeBase"]; len(ids) > 0 {
		read("knowledgeBase", func() (err error) {
			libraries, err = q.ReadLibraries(ctx, db.ReadLibrariesParams{Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace})
			librariesRead = err == nil
			return err
		})
	}
	var topics []db.ReadTopicsRow
	topicsRead := false
	if ids := j.ids["topic"]; len(ids) > 0 && j.by.Visitor != nil {
		read("topic", func() error {
			may, err := q.ReadTopicsOfVisitor(ctx, db.ReadTopicsOfVisitorParams{
				Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace, VisitorID: j.visitor, AgentID: j.by.Visitor.AgentID,
			})
			return j.settle("topic", ids, may, true, err)
		})
	} else if len(ids) > 0 {
		read("topic", func() (err error) {
			topics, err = q.ReadTopics(ctx, db.ReadTopicsParams{Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace})
			topicsRead = err == nil
			return err
		})
	}
	// Nil unless it was read.
	var who *member
	if j.workspace != nil && (len(shown) > 0 || len(j.ids["knowledgeBase"]) > 0 || len(j.ids["topic"]) > 0) {
		read("member", func() error {
			row, err := q.ReadMember(ctx, db.ReadMemberParams{WorkspaceID: *j.workspace, UserID: j.by.UserID})
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			who = newMember(row)
			return nil
		})
	}
	together(work)

	for _, row := range reads {
		j.say("document-read", row.Ref, j.shown(row, files, who))
	}
	if librariesRead {
		_ = j.settle("knowledgeBase", j.ids["knowledgeBase"], nil, true, nil)
		for _, row := range libraries {
			j.say("knowledgeBase", row.ID, j.within(who, "use", "knowledgeBase", row.Workspace, resource{row.Mine, row.Private, row.Level, row.Granted}))
		}
	}
	if topicsRead {
		_ = j.settle("topic", j.ids["topic"], nil, true, nil)
		j.follow(topics, who)
	}
}

// shown judges a document or file that a tool has shown, like `readDocument`
// would now.
func (j *judge) shown(row db.ReadDocumentReadsRow, files map[string]bool, who *member) answer {
	switch {
	case row.Bound:
		return readableIf(row.Reads)
	case !row.Exists && strings.HasPrefix(row.Ref, "docs_"):
		return lost
	case row.Exists && row.Live && j.by.Visitor == nil:
		return j.within(who, "view", "document", row.Workspace, resource{row.Mine, row.Private, row.Level, row.Granted})
	case files == nil:
		return unknown
	}
	return readableIf(files[row.Ref])
}

// within judges what is either in the personal space of the user or in a
// workspace.
func (j *judge) within(who *member, action, kind, workspace string, r resource) answer {
	switch {
	case workspace == "" && r.mine:
		return readable
	case workspace == "" || workspace != j.by.WorkspaceID:
		// Rights are compared with the ID as it was given.
		return lost
	case who == nil:
		return unknown
	}
	return readableIf(who.may(action, kind, r))
}

// follow judges topics by the agents and groups they belong to. All of them have
// to be open to the member.
func (j *judge) follow(rows []db.ReadTopicsRow, who *member) {
	verdicts := map[string]answer{}
	for _, row := range rows {
		verdict := readable
		switch {
		case !row.Follows || j.by.WorkspaceID != *j.workspace:
			// No agent or group belongs to a workspace with space around its ID.
		case who == nil:
			verdict = unknown
		default:
			// Agents and groups have the same rights.
			verdict = readableIf(who.may("view", "agent", resource{row.Mine, row.Private, row.Level, row.Granted}))
		}
		if before, known := verdicts[row.ID]; !known || before == readable {
			verdicts[row.ID] = verdict
		}
	}
	for id, verdict := range verdicts {
		j.say("topic", id, verdict)
	}
}

// settle answers for ids, where named are the readable ones or the lost ones.
func (j *judge) settle(kind string, ids, named []string, areReadable bool, err error) error {
	if err != nil {
		return err
	}
	among := setOf(named)
	for _, id := range ids {
		j.say(kind, id, readableIf(among[id] == areReadable))
	}
	return nil
}

func (j *judge) say(kind, id string, verdict answer) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.answers[kind] == nil {
		j.answers[kind] = map[string]answer{}
	}
	j.answers[kind][id] = verdict
}

// failed notes why something is not known. What cannot pass comes first.
func (j *judge) failed(err error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if err != nil && (j.err == nil || Temporary(j.err)) {
		j.err = err
	}
}

// lack is a right that was missing when it was needed last.
type lack struct {
	at  time.Time
	err error
}

// readSources reads what decides about a kind of source, unless the right to do
// so was missing just now. Without it no request with such a source can be made.
func (s *Store) readSources(ctx context.Context, kind string, run func() error) error {
	if last, lacks := s.lacks.sources.Load(kind); lacks && time.Since(last.(lack).at) < lackTime {
		return last.(lack).err
	}
	err := run()
	if missesRight(err) {
		s.lacks.sources.Store(kind, lack{time.Now(), err})
		slog.Error("runs cannot go on: the account of the workers may not read what decides about a kind of source, see grants.sql", "kind", kind, "error", Loggable(err))
	}
	return err
}

// HeldDocuments returns which ids are documents of the agent, with the ids of
// their bindings. An ID may be that of a binding, a document or the file behind
// one. It follows `heldAgentDocuments`.
func (s *Store) HeldDocuments(ctx context.Context, by Reader, ids []string) (map[string][]string, error) {
	held := map[string][]string{}
	if by.AgentID == "" {
		return held, nil
	}
	having := func(prefix string) []string {
		out, _ := partition(ids, func(id string) bool { return strings.HasPrefix(id, prefix) && isText(id) })
		return out
	}
	bindings, _ := partition(ids, isUUID)
	ask := db.ReadHeldDocumentsParams{
		Bindings: bindings, Documents: having("docs_"), Files: having("file_"), AgentID: by.AgentID, UserID: by.UserID, WorkspaceID: by.workspace(),
		TopicID: by.TopicID,
	}
	ask.ShareID, ask.VisitorID = by.scope()
	if len(ask.Bindings)+len(ask.Documents)+len(ask.Files) == 0 {
		return held, nil
	}
	var rows []db.ReadHeldDocumentsRow
	err := s.readSources(ctx, "held documents", func() (err error) {
		rows, err = db.New(s.pool).ReadHeldDocuments(ctx, ask)
		return err
	})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		held[row.Ref] = append(held[row.Ref], row.ID)
	}
	return held, nil
}

const librarySource = "knowledgeBase:"

// DeletedSources returns which of the sources were deleted for everybody. Only
// libraries are. It follows `deletedContextSources`.
func (s *Store) DeletedSources(ctx context.Context, sources []string) ([]string, error) {
	var ids, known []string
	named := map[string]bool{}
	for _, source := range sources {
		if id, ok := strings.CutPrefix(source, librarySource); ok && id != "" && !named[id] {
			named[id] = true
			ids = append(ids, id)
			if isText(id) {
				known = append(known, id)
			}
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	var rows []string
	err := s.readSources(ctx, "deleted libraries", func() (err error) {
		rows, err = db.New(s.pool).ReadExistingLibraries(ctx, known)
		return err
	})
	if err != nil {
		return nil, err
	}
	existing := setOf(rows)
	var out []string
	for _, id := range ids {
		if !existing[id] {
			out = append(out, librarySource+id)
		}
	}
	return out, nil
}

// member is what somebody may do in a workspace.
type member struct {
	// can has `read document`, `read agent` and `invoke`, curates the kinds whose
	// access levels do not bind this member.
	can, curates map[string]bool
}

// newMember follows `WORKSPACE_ROLE_PERMISSIONS`. There is no row for who is no
// member, and nothing such a person may do, whatever the deployment granted.
func newMember(row db.ReadMemberRow) *member {
	m := &member{can: map[string]bool{}, curates: map[string]bool{}}
	may := func(codes ...string) bool {
		return slices.ContainsFunc(codes, func(code string) bool { return slices.Contains(row.Codes, code) })
	}
	owner := row.Role == "owner"
	curator := owner || row.Role == "admin"
	writer := curator || row.Role == "member"
	reader := writer || row.Role == "viewer"
	m.can["read document"] = reader || may("document:read:all", "document:read:owner")
	m.can["read agent"] = reader || may("agent:read:all", "agent:read:owner")
	m.can["invoke"] = writer || may("ai_model:invoke:all", "ai_model:invoke:owner")
	m.curates["agent"] = curator || may("agent:update:all")
	m.curates["knowledgeBase"] = curator || may("knowledge_base:update:all")
	m.curates["document"] = owner || may("document:update:all")
	return m
}

// may follows `canPerformResourceAction` for the actions `view` and `use`.
func (m *member) may(action, kind string, r resource) bool {
	needs, level := "read "+kind, 0
	if action == "use" {
		needs, level = "invoke", 1
	}
	switch {
	case r.private && !r.mine || !m.can[needs]:
		return false
	case r.mine || m.curates[kind]:
		return true
	}
	// Everything public is open to all members unless somebody said otherwise.
	return rank(cmp.Or(r.level, "edit")) >= level || rank(r.granted) >= level
}

// rank is below every level for one that is not known.
func rank(level string) int { return slices.Index([]string{"view", "use", "edit"}, level) }

// together runs work, a few at once.
func together(work []func()) {
	var all sync.WaitGroup
	next := make(chan func(), len(work))
	for _, each := range work {
		next <- each
	}
	close(next)
	for range min(sourceQueries, len(work)) {
		all.Go(func() {
			for each := range next {
				each()
			}
		})
	}
	all.Wait()
}

var uuid = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func isUUID(id string) bool { return uuid.MatchString(id) }

// isTextHash tells the former name of a persona, the SHA-256 of its text.
func isTextHash(id string) bool {
	return len(id) == 64 && strings.Trim(id, "0123456789abcdef") == ""
}

// partition returns the ids that pass and the others, never nil: the database
// takes that for no list at all.
func partition(ids []string, pass func(string) bool) (yes, no []string) {
	yes, no = []string{}, []string{}
	for _, id := range ids {
		if pass(id) {
			yes = append(yes, id)
		} else {
			no = append(no, id)
		}
	}
	return yes, no
}

func setOf(ids []string) map[string]bool {
	out := make(map[string]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out
}
