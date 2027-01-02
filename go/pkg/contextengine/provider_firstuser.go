package contextengine

import (
	"fmt"
	"slices"
	"strings"
	"unicode"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// firstUserStages put their text into one message before the first user message.
func (e *engine) firstUserStages() []stage {
	p := &e.params
	constant := func(value string) func(*state) string { return func(*state) string { return value } }
	var stages []stage
	add := func(name string, build func(*state) string, after ...any) {
		var then func(*state) *state
		if len(after) > 0 {
			then = marks(after...)
		}
		stages = append(stages, e.firstUser(name, build, then))
	}

	if p.memories == nil {
		add("UserMemoryInjector", constant(""))
	} else {
		add("UserMemoryInjector", constant(userMemory(p.memories)), "userMemoryInjected", true)
	}
	if expertise := p.expertise; js.Truthy(expertise.Get("renderedContext")) {
		domains, lessons := list(expertise.Get("domains")), 0
		for _, domain := range domains {
			lessons += len(list(obj(domain).Get("lessonIds")))
		}
		add("ExpertiseContextInjector", constant(js.AsString(expertise.Get("renderedContext"))),
			"expertiseContentHash", expertise.Get("contentHash"), "expertiseDomainCount", float64(len(domains)), "expertiseLessonCount", float64(lessons))
	} else {
		add("ExpertiseContextInjector", constant(""))
	}
	if e.isGroup {
		add("GroupContextInjector", constant(groupContext(p.group)), "groupContextInjected", true)
	} else {
		add("GroupContextInjector", constant(""))
	}
	add("DiscordContextProvider", constant(discordContext(p.discord)))
	if plan := obj(p.planTodo.Get("plan")); js.Truthy(p.planTodo.Get("enabled")) && plan != nil && !js.Truthy(plan.Get("completed")) {
		add("PlanInjector", constant(formatPlan(plan)), "planInjected", true, "planId", plan.Get("id"))
	} else {
		add("PlanInjector", constant(""))
	}
	files, bases := list(p.knowledge.Get("fileContents")), list(p.knowledge.Get("knowledgeBases"))
	if len(files)+len(bases) > 0 {
		add("KnowledgeInjector", constant(agentKnowledge(files, bases, e.canReadAttachment)),
			"knowledgeInjected", true, "filesCount", float64(len(files)), "knowledgeBasesCount", float64(len(bases)))
	} else {
		add("KnowledgeInjector", constant(""))
	}
	add("AgentDocumentContextInjector", func(s *state) string { return e.documentsAt("before-first-user", s.messages) })
	if tools := e.availableTools(); len(tools) > 0 {
		add("ToolDiscoveryProvider", constant(availableTools(tools)), "toolDiscoveryContext", js.Obj("injected", true, "toolsCount", float64(len(tools))))
	} else {
		add("ToolDiscoveryProvider", constant(""))
	}
	if p.agentBuilder != nil {
		add("AgentBuilderContextInjector", constant(agentBuilder(p.agentBuilder)), "agentBuilderContextInjected", true)
	} else {
		add("AgentBuilderContextInjector", constant(""))
	}
	stages = append(stages, e.agentManagementStage())
	if p.groupBuilder != nil {
		add("GroupAgentBuilderContextInjector", constant(groupBuilder(p.groupBuilder)), "groupAgentBuilderContextInjected", true)
	} else {
		add("GroupAgentBuilderContextInjector", constant(""))
	}
	return stages
}

func userMemory(memories object) string {
	parts := []string{
		"<instruction>The following are memories about this user retrieved from previous conversations. Use this information to personalize your responses and maintain continuity.</instruction>",
	}
	if persona := obj(memories.Get("persona")); js.Truthy(persona.Get("narrative")) || js.Truthy(persona.Get("tagline")) {
		tag := "<persona"
		if js.Truthy(persona.Get("tagline")) {
			tag += fmt.Sprintf(` tagline="%s"`, text(persona.Get("tagline")))
		}
		parts = append(parts, tag+">\n"+text(or(persona.Get("narrative"), ""))+"\n</persona>")
	}
	section := func(name string, keep func(object) bool, render func(object) string) {
		if items := filter(list(memories.Get(name)), keep); len(items) > 0 {
			parts = append(parts, fmt.Sprintf("<%s count=\"%d\">\n%s\n</%s>", name, len(items), mapText(items, "\n", render), name))
		}
	}
	anyOf := func(item object, keys ...string) bool {
		return slices.ContainsFunc(keys, func(key string) bool { return js.Truthy(item.Get(key)) })
	}
	section("identities", func(i object) bool { return anyOf(i, "id", "description", "role", "type") }, func(i object) string {
		tag := "  <identity"
		for _, key := range []string{"type", "role", "id"} {
			if js.Truthy(i.Get(key)) {
				tag += fmt.Sprintf(` %s="%s"`, key, text(i.Get(key)))
			}
		}
		if at := i.Get("capturedAt"); js.Truthy(at) {
			tag += fmt.Sprintf(` capturedAt="%s"`, dateOnly(at))
		}
		return tag + ">" + text(or(i.Get("description"), "")) + "</identity>"
	})
	section("contexts", func(i object) bool { return anyOf(i, "id", "title", "description") }, func(i object) string {
		return fmt.Sprintf(`  <context id="%s" title="%s">%s</context>`, text(or(i.Get("id"), "")), text(or(i.Get("title"), "")), text(or(i.Get("description"), "")))
	})
	section("preferences", func(i object) bool { return anyOf(i, "conclusionDirectives") }, func(i object) string {
		return fmt.Sprintf(`  <preference id="%s">%s</preference>`, text(or(i.Get("id"), "")), text(i.Get("conclusionDirectives")))
	})
	if len(parts) == 1 {
		return ""
	}
	return "<user_memory>\n" + strings.Join(parts, "\n") + "\n</user_memory>"
}

func groupContext(group object) string {
	members := mapText(list(group.Get("members")), "\n", func(m object) string {
		you := ""
		if sameValue(m.Get("id"), group.Get("currentAgentId")) {
			you = ` you="true"`
		}
		return fmt.Sprintf(`  <member name="%s" id="%s"%s />`, text(m.Get("name")), text(m.Get("id")), you)
	})
	content := texts.GroupContext
	for _, field := range [][2]string{
		{"AGENT_NAME", "currentAgentName"}, {"AGENT_ROLE", "currentAgentRole"}, {"AGENT_ID", "currentAgentId"},
		{"GROUP_TITLE", "groupTitle"}, {"SYSTEM_PROMPT", "systemPrompt"},
	} {
		content = js.Replace(content, "{{"+field[0]+"}}", text(or(group.Get(field[1]), "")))
	}
	return "<group_context>\n" + js.Replace(content, "{{GROUP_MEMBERS}}", members) + "\n</group_context>"
}

func discordContext(c object) string {
	guild, channel, thread := obj(c.Get("guild")), obj(c.Get("channel")), obj(c.Get("thread"))
	if guild == nil && channel == nil {
		return ""
	}
	parts := []string{}
	tag := func(name string, place object) {
		if place == nil {
			return
		}
		line := fmt.Sprintf(`  <%s id="%s"`, name, text(place.Get("id")))
		if js.Truthy(place.Get("name")) {
			line += fmt.Sprintf(` name="%s"`, text(place.Get("name")))
		}
		if name == "channel" {
			if kind := place.Get("type"); !js.IsUndefined(kind) {
				line += fmt.Sprintf(` type="%s"`, text(kind))
			}
			if js.Truthy(place.Get("topic")) {
				line += fmt.Sprintf(` topic="%s"`, text(place.Get("topic")))
			}
		}
		parts = append(parts, line+" />")
	}
	tag("guild", guild)
	tag("channel", channel)
	tag("thread", thread)
	parts = append(parts, "  <mention_syntax>To @-mention (notify) someone, write <@USER_ID> with their numeric Discord user id. A plain \"@Name\" is only text and notifies nobody. Mentions in incoming messages appear as \"@Name (<@USER_ID>)\": copy the <@USER_ID> part; the id of whoever wrote a message is the `id` on their <speaker> tag. Never invent an id; if you do not know it, write the name without \"@\".</mention_syntax>")
	return "<discord_context>\n" + strings.Join(parts, "\n") + "\n</discord_context>"
}

func formatPlan(plan object) string {
	lines := []string{"<plan>", "<goal>" + text(plan.Get("goal")) + "</goal>"}
	for _, key := range []string{"description", "context"} {
		if js.Truthy(plan.Get(key)) {
			lines = append(lines, "<"+key+">"+text(plan.Get(key))+"</"+key+">")
		}
	}
	return strings.Join(append(lines, "<status>in_progress</status>", "</plan>"), "\n")
}

func agentKnowledge(files, bases []any, canRead bool) string {
	var parts []string
	switch {
	case len(bases) == 0:
		parts = append(parts, "<instruction>The following files are available. Refer to their content directly to answer questions. No knowledge bases are associated.</instruction>")
	case len(files) == 0:
		parts = append(parts, "<instruction>The following knowledge bases are available for semantic search. Use the searchKnowledgeBase tool to find relevant information.</instruction>")
	default:
		parts = append(parts, "<instruction>The following files and knowledge bases are available. For files, refer to their content directly. For knowledge bases, use the searchKnowledgeBase tool to find relevant information.</instruction>")
	}
	if len(files) > 0 {
		parts = append(parts, fmt.Sprintf("<files totalCount=\"%d\">\n%s\n</files>", len(files), mapText(files, "\n", func(f object) string {
			head := fmt.Sprintf(`<file id="%s" name="%s"`, text(f.Get("fileId")), text(f.Get("filename")))
			if js.Truthy(f.Get("error")) {
				return head + fmt.Sprintf(` error="%s" />`, text(f.Get("error")))
			}
			attributes, body := previewLong(js.AsString(f.Get("content")), canRead, f.Get("fileId"), false, f.Get("originalChars"))
			return head + attributes + ">\n" + body + "\n</file>"
		})))
	}
	if len(bases) > 0 {
		parts = append(parts, fmt.Sprintf("<knowledge_bases totalCount=\"%d\">\n%s\n</knowledge_bases>", len(bases), mapText(bases, "\n", func(b object) string {
			description := ""
			if js.Truthy(b.Get("description")) {
				description = fmt.Sprintf(` description="%s"`, text(b.Get("description")))
			}
			return fmt.Sprintf(`<knowledge_base id="%s" name="%s"%s />`, text(b.Get("id")), text(b.Get("name")), description)
		})))
	}
	return "<agent_knowledge>\n" + strings.Join(parts, "\n") + "\n</agent_knowledge>"
}

func availableTools(tools []any) string {
	return "<available_tools description=\"These tools are installed but not yet enabled. Use activateTools to enable them when needed.\">\n" +
		mapText(tools, "\n", func(t object) string {
			return fmt.Sprintf(`  <tool identifier="%s" name="%s">%s</tool>`, text(t.Get("identifier")), text(t.Get("name")), text(t.Get("description")))
		}) + "\n</available_tools>"
}

// labelled is an escaped name with its description.
func labelled(name, description any) string {
	if js.Truthy(description) {
		return escapeXML(name) + " - " + escapeXML(description)
	}
	return escapeXML(name)
}

func officialTools(tools []any) string {
	var sections []string
	for _, kind := range [][2]string{{"builtin", "builtin_tools"}, {"composio", "composio_tools"}, {"lobehub-skill", "lobehub_skill_tools"}} {
		shown := filter(tools, func(t object) bool { return t.Get("type") == kind[0] })
		if len(shown) == 0 {
			continue
		}
		sections = append(sections, "  <"+kind[1]+">\n"+mapText(shown, "\n", func(t object) string {
			installed := ""
			if kind[0] != "builtin" {
				installed = fmt.Sprintf(` installed="%t"`, js.Truthy(t.Get("installed")))
			}
			return fmt.Sprintf(`    <tool id="%s"%s enabled="%t">%s</tool>`, text(t.Get("identifier")), installed, js.Truthy(t.Get("enabled")), labelled(t.Get("name"), t.Get("description")))
		})+"\n  </"+kind[1]+">")
	}
	if sections == nil {
		return ""
	}
	return "<available_official_tools>\n" + strings.Join(sections, "\n") + "\n</available_official_tools>"
}

func questionTags(questions []any) string {
	lines := make([]string, len(questions))
	for i, question := range questions {
		lines[i] = "    <question>" + escapeXML(question) + "</question>"
	}
	return strings.Join(lines, "\n")
}

func shortened(value any, limit int) string {
	s := js.AsString(value)
	if js.Units(s) > limit {
		return js.Head(s, limit) + "..."
	}
	return s
}

func agentBuilder(c object) string {
	var parts []string
	if meta := obj(c.Get("meta")); meta != nil {
		fields := []string{"  <name>" + escapeXML(or(trimmed(meta.Get("name")), trimmed(meta.Get("title")))) + "</name>"}
		for _, key := range []string{"title", "description", "avatar"} {
			if js.Truthy(meta.Get(key)) {
				fields = append(fields, "  <"+key+">"+escapeXML(meta.Get(key))+"</"+key+">")
			}
		}
		if color := meta.Get("backgroundColor"); js.Truthy(color) {
			fields = append(fields, "  <backgroundColor>"+text(color)+"</backgroundColor>")
		}
		if tags := list(meta.Get("tags")); len(tags) > 0 {
			fields = append(fields, "  <tags>"+js.Join(tags, ", ")+"</tags>")
		}
		parts = append(parts, "<agent_meta>\n"+strings.Join(fields, "\n")+"\n</agent_meta>")
	}
	if config := obj(c.Get("config")); config != nil {
		var fields []string
		if js.Truthy(config.Get("model")) {
			fields = append(fields, fmt.Sprintf(`  <model provider="%s">%s</model>`, text(or(config.Get("provider"), "unknown")), text(config.Get("model"))))
		}
		if plugins := list(config.Get("plugins")); len(plugins) > 0 {
			fields = append(fields, "  <enabled_plugins>"+js.Join(plugins, ", ")+"</enabled_plugins>")
		}
		if opening := config.Get("openingMessage"); js.Truthy(opening) {
			fields = append(fields, "  <openingMessage>"+escapeXML(opening)+"</openingMessage>")
		}
		if questions := list(config.Get("openingQuestions")); len(questions) > 0 {
			fields = append(fields, "  <openingQuestions>\n"+questionTags(questions)+"\n  </openingQuestions>")
		}
		settings := func(tag string, values object) {
			var lines []string
			for key, value := range values.All() {
				if js.IsUndefined(value) {
					continue
				}
				shown := text(value)
				switch value.(type) {
				case nil, []any, object:
					shown = string(js.Stringify(value))
				}
				lines = append(lines, fmt.Sprintf(`    <setting name="%s">%s</setting>`, escapeXML(key), escapeXML(shown)))
			}
			if lines != nil {
				fields = append(fields, "  <"+tag+">\n"+strings.Join(lines, "\n")+"\n  </"+tag+">")
			}
		}
		settings("params", obj(config.Get("params")))
		chat, shown := obj(config.Get("chatConfig")), js.Obj()
		for _, key := range []string{"enableCompressHistory", "enableHistoryCount", "enableReasoning", "enableStreaming", "historyCount", "speakingStyle"} {
			shown.Set(key, chat.Get(key))
		}
		settings("chatConfig", shown)
		if systemRole := js.AsString(config.Get("systemRole")); systemRole != "" {
			fields = append(fields, fmt.Sprintf(`  <systemRole length="%d">%s</systemRole>`, js.Units(systemRole), escapeXML(shortened(systemRole, 10_000))))
		}
		if fields != nil {
			parts = append(parts, "<agent_config>\n"+strings.Join(fields, "\n")+"\n</agent_config>")
		}
	}
	if tools := officialTools(list(c.Get("officialTools"))); tools != "" {
		parts = append(parts, tools)
	}
	if parts == nil {
		return ""
	}
	return "<current_agent_context>\n<instruction>This is the current agent's configuration context. Use this information when the user asks about or wants to modify agent settings. Use updateConfig with togglePlugin to enable/disable tools, or installPlugin to install new tools (including builtin tools, Composio servers, and LobehubSkill providers).</instruction>\n" +
		strings.Join(parts, "\n") + "\n</current_agent_context>"
}

func groupBuilder(c object) string {
	var parts, meta []string
	if js.Truthy(c.Get("groupId")) {
		meta = append(meta, "  <id>"+escapeXML(c.Get("groupId"))+"</id>")
	}
	if js.Truthy(c.Get("groupTitle")) {
		meta = append(meta, "  <title>"+escapeXML(c.Get("groupTitle"))+"</title>")
	}
	if meta != nil {
		parts = append(parts, "<group_meta>\n"+strings.Join(meta, "\n")+"\n</group_meta>")
	}
	if config := obj(c.Get("config")); config != nil {
		var fields []string
		if js.Truthy(config.Get("scene")) {
			fields = append(fields, "  <scene>"+escapeXML(config.Get("scene"))+"</scene>")
		}
		if enabled := config.Get("enableSupervisor"); !js.IsUndefined(enabled) {
			fields = append(fields, fmt.Sprintf("  <enableSupervisor>%t</enableSupervisor>", js.Truthy(enabled)))
		}
		if prompt := js.AsString(config.Get("systemPrompt")); prompt != "" {
			fields = append(fields, fmt.Sprintf(`  <systemPrompt length="%d">%s</systemPrompt>`, js.Units(prompt), escapeXML(shortened(prompt, 500))))
		}
		if opening := config.Get("openingMessage"); js.Truthy(opening) {
			fields = append(fields, "  <openingMessage>"+escapeXML(opening)+"</openingMessage>")
		}
		if questions := list(config.Get("openingQuestions")); len(questions) > 0 {
			fields = append(fields, fmt.Sprintf("  <openingQuestions count=\"%d\">\n%s\n  </openingQuestions>", len(questions), questionTags(questions)))
		}
		if fields != nil {
			parts = append(parts, "<group_config>\n"+strings.Join(fields, "\n")+"\n</group_config>")
		}
	}
	if config := obj(c.Get("supervisorConfig")); config != nil {
		var fields []string
		if js.Truthy(config.Get("model")) {
			fields = append(fields, fmt.Sprintf(`  <model provider="%s">%s</model>`, text(or(config.Get("provider"), "unknown")), text(config.Get("model"))))
		}
		if plugins := list(config.Get("plugins")); len(plugins) > 0 {
			fields = append(fields, "  <enabled_skills>"+js.Join(plugins, ", ")+"</enabled_skills>")
		}
		if fields != nil {
			parts = append(parts, "<supervisor_agent_config>\n"+strings.Join(fields, "\n")+"\n</supervisor_agent_config>")
		}
	}
	if members := list(c.Get("members")); len(members) > 0 {
		parts = append(parts, fmt.Sprintf("<group_members count=\"%d\">\n%s\n</group_members>", len(members), mapText(members, "\n", func(m object) string {
			role := "participant"
			if js.Truthy(m.Get("isSupervisor")) {
				role = "supervisor"
			}
			return fmt.Sprintf(`    <member id="%s" role="%s">%s</member>`, text(m.Get("id")), role, labelled(m.Get("title"), m.Get("description")))
		})))
	}
	if tools := officialTools(list(c.Get("officialTools"))); tools != "" {
		parts = append(parts, tools)
	}
	if parts == nil {
		return ""
	}
	return "<current_group_context>\n<instruction>This is the current group's configuration context. Use this information when the user asks about or wants to modify group settings. Use inviteAgent/removeAgent to manage members, updateGroupPrompt to modify the group's shared prompt, or updateGroup to set the title, avatar, opening message and opening questions.</instruction>\n" +
		strings.Join(parts, "\n") + "\n</current_group_context>"
}

// agentManagementStage also says which agents the user mentioned, right after
// the user's last message.
func (e *engine) agentManagementStage() stage {
	c := e.params.agentManagement
	if !e.isAgentMode || c == nil {
		return e.firstUser("AgentManagementContextInjector", func(*state) string { return "" }, nil)
	}
	content := agentManagement(c)
	return e.firstUser("AgentManagementContextInjector", func(*state) string { return content }, func(s *state) *state {
		if content != "" {
			s.metadata.Set("agentManagementContextInjected", true)
		}
		mentioned := list(c.Get("mentionedAgents"))
		if len(mentioned) == 0 {
			return s
		}
		s = s.clone()
		for i := len(s.messages) - 1; i >= 0; i-- {
			message := obj(s.messages[i])
			if role(message) != "user" || js.Truthy(obj(message.Get("meta")).Get("systemInjection")) {
				continue
			}
			s.messages = slices.Insert(s.messages, i+1, any(e.injected(mentionedAgents(mentioned), "agent-mention-delegation-", "user", "injectType", "agent-mention-delegation")))
			break
		}
		return s
	})
}

func mentionedAgents(agents []any) string {
	return "<mentioned_agents>\n<instruction>The user has @mentioned the following agent(s) in their message. You MUST call the `lobe-agent-management____callAgent` tool to delegate the user's request to the mentioned agent. Do NOT attempt to handle the request yourself — call the agent and let them respond.</instruction>\n" +
		mapText(agents, "\n", func(a object) string {
			return fmt.Sprintf(`  <agent id="%s" name="%s" />`, escapeXML(a.Get("id")), escapeXML(a.Get("name")))
		}) + "\n</mentioned_agents>"
}

func agentManagement(c object) string {
	var parts, rules []string
	if current := obj(c.Get("currentAgent")); current != nil {
		tag := fmt.Sprintf(`<current_agent id="%s"`, escapeXML(current.Get("id")))
		for _, key := range []string{"name", "title"} {
			if value := trimmed(current.Get(key)); value != "" {
				tag += fmt.Sprintf(` %s="%s"`, key, escapeXML(value))
			}
		}
		parts = append(parts, tag+" />")
		rules = append(rules, "The `current_agent` tag is YOU — your own agent ID. When the user asks to modify your settings (model, plugins, system prompt, etc.), use this ID with updateAgent, getAgentDetail, installPlugin, or other Agent Management tools to manage yourself. Do NOT call yourself via callAgent.")
	}
	providers, plugins, agents := list(c.Get("availableProviders")), list(c.Get("availablePlugins")), list(c.Get("availableAgents"))
	if len(providers) > 0 {
		parts = append(parts, "<available_models>\n"+mapText(providers, "\n", func(p object) string {
			models := mapText(list(p.Get("models")), "\n", func(m object) string {
				abilities := obj(m.Get("abilities"))
				tag := fmt.Sprintf(`      <model id="%s"`, text(m.Get("id")))
				for _, ability := range []string{"vision", "video", "audio"} {
					tag += fmt.Sprintf(` %s="%t"`, ability, abilities.Get(ability) == true)
				}
				for _, ability := range []string{"functionCall", "files", "reasoning"} {
					if js.Truthy(abilities.Get(ability)) {
						tag += " " + ability + `="true"`
					}
				}
				return tag + ">" + labelled(m.Get("name"), m.Get("description")) + "</model>"
			})
			return fmt.Sprintf("    <provider id=\"%s\" name=\"%s\">\n%s\n    </provider>", text(p.Get("id")), escapeXML(p.Get("name")), models)
		})+"\n</available_models>")
	}
	if len(agents) > 0 {
		more := ""
		if js.Truthy(c.Get("availableAgentsHasMore")) {
			more = fmt.Sprintf("\n  <note>Only the %d most recently updated agents are listed here. The user has more agents — use the Agent Management `searchAgent` tool (source=\"user\" + keyword) to find others.</note>", len(agents))
		}
		parts = append(parts, "<available_agents>"+more+"\n"+mapText(agents, "\n", func(a object) string {
			return fmt.Sprintf(`    <agent id="%s">%s</agent>`, escapeXML(a.Get("id")), labelled(agentLabel(a, a.Get("title")), a.Get("description")))
		})+"\n</available_agents>")
	}
	var sections []string
	for _, kind := range [][2]string{{"builtin", "builtin_plugins"}, {"composio", "composio_plugins"}, {"lobehub-skill", "lobehub_skill_plugins"}, {"custom", "custom_plugins"}} {
		if shown := filter(plugins, func(p object) bool { return p.Get("type") == kind[0] }); len(shown) > 0 {
			sections = append(sections, "  <"+kind[1]+">\n"+mapText(shown, "\n", func(p object) string {
				return fmt.Sprintf(`    <plugin id="%s">%s</plugin>`, text(p.Get("identifier")), labelled(p.Get("name"), p.Get("description")))
			})+"\n  </"+kind[1]+">")
		}
	}
	if sections != nil {
		parts = append(parts, "<available_plugins>\n"+strings.Join(sections, "\n")+"\n</available_plugins>")
	}
	if parts == nil {
		return ""
	}
	if len(providers)+len(plugins) > 0 {
		rules = append(rules, "When creating or updating agents using the Agent Management tools, you can select from these available models and plugins. Use the exact IDs from this context when specifying model/provider/plugins parameters.")
	}
	if len(plugins) > 0 {
		rules = append(rules, "The `available_plugins` list is ONLY for configuring agents via createAgent, updateAgent, or installPlugin — do NOT pass these plugin IDs to `activateTools`. Only tools listed in `<available_tools>` can be activated in the current conversation.")
	}
	if len(providers) > 0 {
		rules = append(rules, "In `available_models`, `vision`, `video` and `audio` are always explicit and describe native delivery in this workspace, not the full capability of the model: `false` means this workspace will not send that media to the model natively, and a saved user model config can turn it off even when the catalog says the model supports it. So report `false` as \"not delivered in this workspace\", and check the model catalog (for example `lh model list <provider> --json`) before saying a model itself cannot handle a media type. Any other ability attribute that is absent (`functionCall`, `reasoning`, `files`) means unknown, not unsupported.")
	}
	if len(agents) > 0 {
		rules = append(rules, "The `available_agents` section lists the user's other existing agents (you are not in this list). When the user's request clearly matches one of them, you may delegate to it via the Agent Management `callAgent` tool (activating the tool first if it is not already enabled). If no listed agent matches, use `searchAgent` to look further (including the marketplace).")
	}
	return "<agent_management_context>\n<instruction>" + strings.Join(rules, " ") + "</instruction>\n" + strings.Join(parts, "\n") + "\n</agent_management_context>"
}

// agentLabel is agentIdentityLabel: the name with the title behind it, unless
// the name already ends with it.
func agentLabel(agent object, fallback any) any {
	name, title := trimmed(agent.Get("name")), trimmed(agent.Get("title"))
	if name == "" {
		if title == "" {
			return fallback
		}
		return title
	}
	if title == "" || name == title {
		return name
	}
	if head, ok := strings.CutSuffix(name, title); ok && !endsWithWord(head) {
		return name
	}
	return name + " (" + title + ")"
}

func endsWithWord(s string) bool {
	if js.Units(s) == 0 {
		return false
	}
	last := []rune(js.Slice(s, -1, js.Units(s)))
	return len(last) == 1 && (unicode.IsLetter(last[0]) || unicode.IsNumber(last[0]))
}

// sameValue is `===` for the plain values ids hold.
func sameValue(a, b any) bool {
	switch a.(type) {
	case nil, bool, float64, string:
		return a == b
	}
	return js.IsUndefined(a) && js.IsUndefined(b)
}
