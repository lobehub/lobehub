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

	"github.com/jackc/pgx/v5"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

const (
	// sourceTime is how long the database may take to judge the sources of a
	// request. LobeHub Server is asked then.
	sourceTime = 3 * time.Second
	// sourceQueries is how many statements run at once for one request. The
	// turns of a worker share its connections.
	sourceQueries = 2
	// lackTime is how long a right that is missing is not tried again. Every
	// attempt would be an error in the log of the database.
	lackTime = 5 * time.Minute
)

// errLacks is the answer without a question to the database.
var errLacks = errors.New("this account may not read what decides")

var memoryTypes = []string{"activities", "contexts", "identities", "preferences"}

// Reader is who a conversation reads its sources as.
type Reader struct {
	UserID, WorkspaceID string
	// AgentID is the agent whose documents the conversation has.
	AgentID string
}

// Judgement is what became of sources. One that is in neither list may still be
// read.
type Judgement struct {
	// Lost may no longer be read.
	Lost []string
	// Unknown can only be judged by LobeHub Server: of a kind that is not known
	// here, or because the database did not answer. They are never readable.
	Unknown []string
	// Failed is set when the database did not answer for some of them.
	Failed bool
}

// What decides about a document, library, agent or group, apart from the member.
type resource struct {
	mine, private bool
	// level is what every member may do, granted what this one may in addition.
	level, granted string
}

// JudgeSources finds out which sources a turn may no longer read. It follows
// `revokedContextSources` for everybody but the visitors of a shared agent. The
// answer has the order of the question.
func (s *Store) JudgeSources(ctx context.Context, by Reader, sources []string) Judgement {
	j := &judge{Store: s, by: by, workspace: given(by.WorkspaceID), ids: map[string][]string{}, answers: map[string]map[string]answer{}}
	if by.UserID == "" || by.AgentID == "" || strings.TrimSpace(by.WorkspaceID) != by.WorkspaceID {
		return Judgement{Unknown: sources}
	}
	seen := map[string]bool{}
	for _, source := range sources {
		if kind, id, ok := strings.Cut(source, ":"); ok && !seen[source] {
			seen[source] = true
			j.ids[kind] = append(j.ids[kind], id)
		}
	}
	j.judge(ctx)

	var out Judgement
	for _, source := range sources {
		switch j.about(source) {
		case lost:
			out.Lost = append(out.Lost, source)
		case unknown:
			out.Unknown = append(out.Unknown, source)
		}
	}
	out.Failed = j.failed
	return out
}

// answer about a source. Without one nobody knows.
type answer int

const (
	unknown answer = iota
	readable
	lost
)

func (a answer) String() string { return [...]string{"unknown", "readable", "lost"}[a] }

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
	// ids are the sources without their kinds, each once.
	ids map[string][]string

	mu      sync.Mutex
	answers map[string]map[string]answer
	failed  bool
}

func (j *judge) about(source string) answer {
	kind, id, ok := strings.Cut(source, ":")
	switch {
	case !ok:
		return unknown
	case kind == "skill" || kind == "tool":
		// The engine compares them with what the request offers.
		return readable
	}
	return j.answers[kind][id]
}

// judge reads what it has to, every kind by itself.
func (j *judge) judge(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, sourceTime)
	defer cancel()
	q := db.New(j.pool)
	var work []func()
	read := func(kind string, run func() error) {
		work = append(work, func() {
			if err := j.readSources(ctx, kind, run); err != nil {
				j.gaveUp()
			}
		})
	}

	bindings, documents := partition(j.ids["document"], isUUID)
	if len(j.ids["document"]) > 0 {
		read("document", func() error {
			gone, err := q.ReadLostBindings(ctx, db.ReadLostBindingsParams{
				Bindings: bindings, Documents: documents, AgentID: j.by.AgentID, UserID: j.by.UserID, WorkspaceID: j.workspace,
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
	// Memories of other types are left to LobeHub Server.
	memories, _ := partition(j.ids["memory"], func(id string) bool {
		kind, _, ok := strings.Cut(id, ":")
		return ok && slices.Contains(memoryTypes, kind)
	})
	if len(memories) > 0 {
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
	if all := j.ids["memory-persona"]; len(all) > 0 {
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
			})
			return j.settle("document-read", shownBindings, gone, false, err)
		})
	}
	var reads []db.ReadDocumentReadsRow
	if len(shown) > 0 {
		read("document-read", func() (err error) {
			reads, err = q.ReadDocumentReads(ctx, db.ReadDocumentReadsParams{Ids: shown, AgentID: j.by.AgentID, UserID: j.by.UserID, WorkspaceID: j.workspace})
			return err
		})
	}
	var files map[string]bool
	if ids := slices.Concat(j.ids["file"], shown); len(ids) > 0 {
		read("file", func() error {
			may, err := q.ReadReadableFiles(ctx, db.ReadReadableFilesParams{Ids: ids, UserID: j.by.UserID, WorkspaceID: j.workspace})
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
	if ids := j.ids["topic"]; len(ids) > 0 {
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
	case row.Exists && row.Live:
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
	case j.workspace == nil || workspace != *j.workspace:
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
		case row.Unnamed:
			// Only its session tells the agent.
			verdict = unknown
		case row.Follows && who == nil:
			verdict = unknown
		case row.Follows:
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

// gaveUp leaves sources to LobeHub Server.
func (j *judge) gaveUp() {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.failed = true
}

// readSources reads what decides about a kind of source, unless the right to do
// so was missing just now.
func (s *Store) readSources(ctx context.Context, kind string, run func() error) error {
	if at, lacks := s.lacks.sources.Load(kind); lacks && time.Since(at.(time.Time)) < lackTime {
		return errLacks
	}
	err := run()
	switch {
	case err == nil:
	case missesRight(err):
		if at, lacks := s.lacks.sources.Swap(kind, time.Now()); !lacks || time.Since(at.(time.Time)) >= lackTime {
			slog.Warn("LobeHub Server is asked about sources of a kind: this account may not read what decides, see grants.sql", "kind", kind)
		}
	case !errors.Is(ctx.Err(), context.Canceled):
		slog.Warn("LobeHub Server is asked about sources of a kind: the database did not tell", "kind", kind, "error", Loggable(err))
	}
	return err
}

// HeldDocuments returns which ids are documents of the agent, with the ids of
// their bindings. An ID may be that of a binding, a document or the file behind
// one. It follows `heldAgentDocuments`.
func (s *Store) HeldDocuments(ctx context.Context, by Reader, ids []string) (map[string][]string, error) {
	if by.UserID == "" || by.AgentID == "" || strings.TrimSpace(by.WorkspaceID) != by.WorkspaceID {
		return nil, errors.New("nobody reads these documents")
	}
	held := map[string][]string{}
	having := func(prefix string) []string {
		out, _ := partition(ids, func(id string) bool { return strings.HasPrefix(id, prefix) })
		return out
	}
	bindings, _ := partition(ids, isUUID)
	ask := db.ReadHeldDocumentsParams{
		Bindings: bindings, Documents: having("docs_"), Files: having("file_"), AgentID: by.AgentID, UserID: by.UserID, WorkspaceID: given(by.WorkspaceID),
	}
	if len(ask.Bindings)+len(ask.Documents)+len(ask.Files) == 0 {
		return held, nil
	}
	within, cancel := context.WithTimeout(ctx, sourceTime)
	defer cancel()
	var rows []db.ReadHeldDocumentsRow
	err := s.readSources(within, "held documents", func() (err error) {
		rows, err = db.New(s.pool).ReadHeldDocuments(within, ask)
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
	var ids []string
	named := map[string]bool{}
	for _, source := range sources {
		if id, ok := strings.CutPrefix(source, librarySource); ok && id != "" && !named[id] {
			named[id] = true
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	within, cancel := context.WithTimeout(ctx, sourceTime)
	defer cancel()
	var rows []string
	err := s.readSources(within, "deleted libraries", func() (err error) {
		rows, err = db.New(s.pool).ReadExistingLibraries(within, ids)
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

// partition returns the ids that pass and the others, never nil: the database
// takes that for no list at all.
// isTextHash tells the former name of a persona, the SHA-256 of its text.
func isTextHash(id string) bool {
	return len(id) == 64 && strings.Trim(id, "0123456789abcdef") == ""
}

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
