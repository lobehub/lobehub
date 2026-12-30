// Package contextengine builds the messages of a model request the way
// LobeHub's context engine does: it adds the system prompt and everything the
// agent should know, flattens grouped messages, shortens old results and pairs
// tool calls with results. The output has the same bytes as the TypeScript
// version for the same input.
package contextengine

import (
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Input is the object LobeHub's server passes to serverMessagesEngine, read
// with js.Parse. Model capabilities are booleans instead of functions. Build
// does not change it, so a turn can reuse one Input and replace only what
// changed: Input.With("messages", …, "forceFinish", true).
type Input = *js.Object

// Env supplies what the TypeScript version reads from its surroundings. The
// functions must be safe for concurrent use when Build calls share an Env.
type Env struct {
	Now time.Time
	// LiteralMark returns 24 random hexadecimal digits.
	LiteralMark func() string
	// ValidateSources returns the ids of the sources the agent may no longer
	// use. Only replay needs it.
	ValidateSources func(ctx context.Context, sourceIDs []string) ([]string, error)
	// FindDeletedSources returns which of the sources that were just revoked, all
	// of them libraries, were deleted and not merely closed to the user. Without
	// it they count as closed.
	FindDeletedSources func(ctx context.Context, sourceIDs []string) ([]string, error)
	// FindHeldDocuments returns which of the ids that tools named are documents
	// of the agent, each with the ids of its bindings. Without it, tool results
	// name no sources.
	FindHeldDocuments func(ctx context.Context, ids []string) (*js.Object, error)
	// ToolNameMaxLength is the length from which tool names are hashed. Zero
	// means no limit.
	ToolNameMaxLength int
}

// Output is the result of Build.
type Output struct {
	Messages []any
	// Metadata holds what each stage recorded, for the trace.
	Metadata *js.Object
	// Snapshot records the context this request added. Nil without replay.
	Snapshot *js.Object
	// Reset is set when earlier messages had to be left out.
	Reset *HistoryReset
	// Filled are the names of the placeholders in the request.
	Filled map[string]bool
	// SystemParts are the texts the system providers added, in pipeline
	// order. Later stages can still change the system message.
	SystemParts []SystemPart
	// FirstUserParts are the texts the providers put before the first user
	// message, such as the memories of the user, in pipeline order.
	FirstUserParts []SystemPart
}

// SystemPart is the text one provider added to a message. Items name what
// the text is made of where a provider says, such as each skill it lists.
type SystemPart struct {
	Source string
	Text   string
	Items  []SystemPart
}

type engine struct {
	env            Env
	systemParts    []SystemPart
	firstUserParts []SystemPart
	// partItems are what the provider that runs now says its text holds.
	partItems []SystemPart
	now       float64
	params    params
	variables *variables
	reset     *HistoryReset
	replay    *replayer

	isGroup, isAgentMode                bool
	canActivateSkill, skillStore        bool
	canReadAttachment, canReadDocuments bool
	currentUserMessage                  string
	injectable                          injectable
}

// params is the input after the rules of buildMessagesEngineParams.
type params struct {
	messages        []any
	model, provider string
	capabilities    object
	canUseFC        bool
	runtimePrompt   bool

	systemRole, connectorNote, inputTemplate any
	modelDisplayName, modelKnowledgeCutoff   any
	inlineVisuals, mcpApps, forceFinish      any
	enableHistoryCount, historyCount         any
	staleTrim                                any

	identity, accountContext, evalContext, botPlatform, workspace object
	memories, expertise, group, discord, planTodo, knowledge      object
	agentBuilder, agentManagement, groupBuilder                   object
	documentChanges, skillChanges, sandboxChanges, initialContext object

	projectInstructions, additionalContexts, documents []any
	topicReferences, documentReferences, revokedReads  []any
	manifests, enabledSkills, toolIDs, discoverable    []any
	previewFileIDs, disabledTools                      []any
	anchor                                             bool
	replay, replayRuntime                              object
	// renamed maps the former identifiers of tools to the present ones.
	renamed object
}

// current is the name LobeHub has now for one of its tools.
func (p *params) current(identifier string) string {
	if name, ok := p.renamed.Get(identifier).(string); ok {
		return name
	}
	return identifier
}

// Build runs the whole pipeline.
func Build(ctx context.Context, input Input, env Env) (Output, error) {
	return build(ctx, input, env, nil)
}

func build(ctx context.Context, input Input, env Env, observe func(name string, s *state)) (out Output, err error) {
	// The input comes from outside. A shape no stage expects must not take the
	// process down.
	defer func() {
		if cause := recover(); cause != nil {
			err = fmt.Errorf("context input is malformed: %v", cause)
		}
	}()
	e := &engine{env: env, now: float64(env.Now.UnixMilli())}
	if err := e.read(input); err != nil {
		return Output{}, err
	}
	if e.params.replay != nil {
		if err := e.prepareReplay(ctx); err != nil {
			return Output{}, err
		}
	}
	stages, err := e.stages()
	if err != nil {
		return Output{}, err
	}
	s, err := runStages(stages, &state{messages: slices.Clone(e.params.messages), metadata: js.Obj()}, observe)
	if err != nil {
		return Output{}, err
	}
	return Output{
		Messages: s.messages,
		Metadata: s.metadata,
		Snapshot: obj(s.metadata.Get("contextReplaySnapshot")),
		Reset:    e.reset,
		Filled:   e.variables.filled,

		SystemParts:    e.systemParts,
		FirstUserParts: e.firstUserParts,
	}, nil
}

var (
	currentDate        = regexp.MustCompile(`Current date: \d{4}-\d{2}-\d{2}`)
	errInvalidTime     = errors.New("Invalid time value")
	anchoringProviders = []string{"openai", "chatgpt", "deepseek", "lobehub"}
)

func (e *engine) read(input Input) error {
	get := input.Get
	p := &e.params
	tools, capabilities := obj(get("toolsConfig")), obj(get("capabilities"))
	world := obj(get("evalContext"))
	*p = params{
		messages: list(get("messages")), model: js.AsString(get("model")), provider: js.AsString(get("provider")),
		capabilities: capabilities, canUseFC: capabilities.Get("isCanUseFC") != false, runtimePrompt: get("runtimePrompt") != "none",
		systemRole: get("systemRole"), connectorNote: get("connectorOwnershipNote"), inputTemplate: get("inputTemplate"),
		modelDisplayName: get("modelDisplayName"), modelKnowledgeCutoff: get("modelKnowledgeCutoff"),
		inlineVisuals: get("inlineVisuals"), mcpApps: get("enableMcpAppContext"), forceFinish: get("forceFinish"),
		enableHistoryCount: get("enableHistoryCount"), historyCount: get("historyCount"), staleTrim: get("enableStaleToolResultTrim"),
		evalContext: world, botPlatform: obj(get("botPlatformContext")), group: obj(get("agentGroup")), discord: obj(get("discordContext")),
		planTodo: obj(get("planTodo")), knowledge: obj(get("knowledge")), initialContext: obj(get("initialContext")),
		documentChanges: obj(get("agentDocumentChanges")), projectInstructions: list(get("projectInstructions")),
		additionalContexts: list(get("additionalContexts")), documents: list(get("agentDocuments")),
		topicReferences: list(get("topicReferences")), documentReferences: list(get("documentReferences")),
		revokedReads: list(get("revokedDocumentReads")), toolIDs: list(tools.Get("tools")), previewFileIDs: list(get("attachmentPreviewFileIds")),
		disabledTools: list(tools.Get("disabledToolIdentifiers")), replay: obj(get("contextReplay")),
		renamed: obj(get("renamedTools")),
	}
	if pageAgent := any(p.current("lobe-page-agent")); js.Nullish(tools.Get("disabledToolIdentifiers")) && !slices.Contains(p.toolIDs, pageAgent) {
		p.disabledTools = []any{pageAgent}
	}
	// A provider the app does not know speaks the OpenAI protocol.
	p.anchor = p.replay != nil || slices.Contains(anchoringProviders, p.provider) || !slices.Contains(texts.Providers, p.provider)

	// An evaluation runs on the clock of its case.
	timezone, clock, valid := js.AsString(get("userTimezone")), e.env.Now, true
	manifests := list(tools.Get("manifests"))
	hasTimezone := !js.Nullish(get("userTimezone"))
	if date := world.Get("sessionDate"); js.Truthy(date) {
		timezone, hasTimezone = js.AsString(first(world.Get("timezone"), "UTC")), true
		millis := toMillis(date)
		if valid = !math.IsNaN(millis); valid {
			clock = time.UnixMilli(int64(millis))
		}
		if manifests != nil {
			zone, ok := js.Zone(timezone)
			if !ok {
				return fmt.Errorf("Invalid time zone specified: %s", timezone)
			}
			if !valid {
				return errInvalidTime
			}
			manifests = pinDates(manifests, clock.In(zone).Format(time.DateOnly))
		}
	}
	zone := timezone
	if zone == "" {
		zone = "UTC"
	}
	e.variables = &variables{model: p.model, provider: p.provider, timezone: zone, now: clock, valid: valid, values: obj(get("additionalVariables")), filled: map[string]bool{}}

	if p.runtimePrompt {
		p.manifests, p.identity = manifests, obj(get("agentIdentity"))
		p.accountContext, p.agentBuilder = obj(get("agentAccountContext")), obj(get("agentBuilderContext"))
		p.agentManagement, p.groupBuilder = obj(get("agentManagementContext")), obj(get("groupAgentBuilderContext"))
		p.workspace = obj(get("workspaceContext"))
		p.skillChanges, p.sandboxChanges = obj(get("skillChanges")), obj(get("sandboxChanges"))
		p.enabledSkills = list(obj(get("skillsConfig")).Get("enabledSkills"))
		p.discoverable = list(obj(get("toolDiscoveryConfig")).Get("availableTools"))
		p.memories = obj(obj(get("userMemory")).Get("memories"))
		if js.Truthy(get("enableExpertise")) {
			p.expertise = obj(get("expertise"))
		}
		if p.replay != nil {
			runtime := js.Obj()
			if given := obj(p.replay.Get("runtimeContext")); given != nil {
				runtime = given.Clone()
			}
			mode := "agent"
			if get("enableAgentMode") == false {
				mode = "chat"
			}
			if !hasTimezone {
				timezone = "UTC"
			}
			p.replayRuntime = runtime.Set("conversationMode", mode).Set("timezone", timezone)
		}
	}
	e.isAgentMode = get("enableAgentMode") != false
	e.isGroup = e.hasAgentMap() || js.Truthy(p.group.Get("currentAgentId")) || js.Truthy(p.group.Get("members"))
	return nil
}

func (e *engine) hasAgentMap() bool { return obj(e.params.group.Get("agentMap")).Len() > 0 }

// pinDates makes a tool prompt that states the current date agree with the
// clock of the evaluation.
func pinDates(manifests []any, date string) []any {
	next := slices.Clone(manifests)
	for i, item := range manifests {
		manifest := obj(item)
		if before, ok := isString(manifest.Get("systemRole")); ok {
			if after := currentDate.ReplaceAllLiteralString(before, "Current date: "+date); after != before {
				next[i] = manifest.With("systemRole", after)
			}
		}
	}
	return next
}

// currentUserMessage is the text load rules match against.
func currentUserMessage(messages []any) string {
	for _, item := range slices.Backward(messages) {
		message := obj(item)
		if content, ok := isString(message.Get("content")); ok && role(message) == "user" {
			return content
		}
	}
	return ""
}

func (e *engine) availableTools() []any { return e.params.discoverable }

func (e *engine) canUseTool(id string) bool {
	return e.params.canUseFC && slices.Contains(e.params.toolIDs, any(id))
}

// stages is the pipeline in the order of the TypeScript engine.
func (e *engine) stages() ([]stage, error) {
	p := &e.params
	if !e.isAgentMode {
		p.documents, p.agentManagement = nil, nil
	}
	e.currentUserMessage = currentUserMessage(p.messages)
	if e.replay != nil {
		// The model still sees what earlier messages referred to.
		content := ""
		if at := lastIndexOfRole(p.messages, "user"); at >= 0 {
			content = js.AsString(obj(p.messages[at]).Get("content"))
		}
		p.documentReferences = referred(content, "document", p.documentReferences)
		p.topicReferences = referred(content, "topic", p.topicReferences)
	}
	e.canReadAttachment = e.canUseTool("builtin-attachments") || e.canUseTool("lobe-attachments")
	e.canReadDocuments = e.canUseTool("lobe-agent-documents")
	skills := find(p.manifests, func(m object) bool { return m.Get("identifier") == "builtin-skills" })
	e.canActivateSkill = e.canUseTool("builtin-skills") &&
		(skills == nil || find(list(skills.Get("api")), func(api object) bool { return api.Get("name") == "activateSkill" }) != nil)
	store := p.current(skillStore)
	e.skillStore = hasManifest(p.manifests, store) || hasManifest(p.discoverable, store)

	stages := slices.Concat(
		[]stage{
			plain("ConversationLiteralGuardProcessor", e.protectLiterals),
			plain("PlaceholderMessageFilterProcessor", dropPlaceholders),
			{"HistoryTruncateProcessor", e.truncateHistory},
		},
		e.systemStages(), e.firstUserStages(), e.perMessageStages(), e.tailStages(), e.flattenStages(), e.groupStages(),
		[]stage{
			plain("ActivationResultTrimProcessor", e.trimActivations),
			plain("StaleToolResultTrimProcessor", e.trimStaleResults),
			plain("PlaceholderVariablesProcessor", e.fillPlaceholders),
			plain("ReactionFeedbackProcessor", reactionFeedback),
			plain("AgentSenderMessageProcessor", e.agentSenders),
		})
	if e.replay != nil {
		e.replay.session = js.AsString(p.replay.Get("sessionKey"))
		if js.Nullish(p.replay.Get("sessionKey")) {
			e.replay.session = strings.Join([]string{p.provider, p.model,
				text(first(p.replay.Get("actorId"), p.group.Get("currentAgentId"), "default")), text(first(p.group.Get("currentAgentRole"), "agent"))}, ":")
		}
		if err := e.replay.start(); err != nil {
			return nil, err
		}
		for i, own := range stages {
			stages[i] = e.replay.capture(own)
		}
		stages = append(stages, plain("ContextReplay", e.replay.materialize))
	}
	stages = append(stages,
		plain("MessageContentProcessor", e.messageContents),
		plain("ToolCallProcessor", e.toolCalls),
		plain("DisabledToolCallFilter", e.dropDisabledCalls),
		plain("ToolMessageReorder", pairResults),
		plain("ForceFinishSummaryInjector", e.forceFinish))
	if p.anchor {
		stages = append(stages, plain("ToolActivationAnchorProcessor", e.anchorActivations))
	}
	return append(stages, plain("MessageCleanupProcessor", cleanMessages)), nil
}

var (
	markdownEscape = regexp.MustCompile("\\\\([<>_*[\\]()#`~|])")
	documentID     = regexp.MustCompile(`\bid="([^"]+)"`)
	topicID        = regexp.MustCompile(`id="([^"]+)"`)
	documentTag    = regexp.MustCompile(`<refer_document[\s\x{0b}\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]([^>]*)>`)
	topicTag       = regexp.MustCompile(`<refer_topic[\s\x{0b}\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]([^>]*)>`)
)

// referred keeps the references that a message names.
func referred(content, kind string, references []any) []any {
	content = markdownEscape.ReplaceAllString(content, "$1")
	tag, attribute := topicTag, topicID
	if kind == "document" {
		tag, attribute = documentTag, documentID
	}
	ids := map[string]bool{}
	for _, m := range tag.FindAllStringSubmatch(content, -1) {
		if id := attribute.FindStringSubmatch(m[1]); id != nil {
			ids[id[1]] = true
		}
	}
	return filter(references, func(reference object) bool { return ids[text(reference.Get(kind+"Id"))] })
}
