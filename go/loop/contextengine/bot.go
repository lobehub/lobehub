package contextengine

import (
	"fmt"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

var htmlText = strings.NewReplacer("<", "&lt;", ">", "&gt;", "&", "&amp;", `"`, "&quot;", "'", "&#39;")

func escapeHTML(value any) string { return htmlText.Replace(js.AsString(value)) }

// botPlatformContext is formatBotPlatformContext: what an agent that talks in a
// chat app has to know about the place.
func botPlatformContext(c object) string {
	platform, followup := text(c.Get("platformName")), c.Get("wakeKind") == "followup"
	canReadHistory := js.IsUndefined(c.Get("canReadHistory")) || js.Truthy(c.Get("canReadHistory"))
	standDown := js.Truthy(c.Get("standDown"))
	lines := []string{
		fmt.Sprintf(`<bot_platform_context platform="%s">`, platform),
		fmt.Sprintf("You are a participant in a **%s** conversation — not an external assistant being consulted.", platform),
		"",
		"<behavior>",
		"- Act like a knowledgeable group member: respond naturally, stay on topic, and match the conversational tone.",
	}
	add := func(more ...string) { lines = append(lines, more...) }
	switch {
	case canReadHistory:
		add("- When the user's message references prior context you don't have (e.g. \"what do you think?\", \"summarize this\", \"look at that\"), use `readMessages` IMMEDIATELY to fetch recent chat history before responding. Never ask the user to repeat what was already said in the channel.",
			"- When you lack enough context to give a useful answer, silently read more history rather than asking clarifying questions — the answer is usually already in the chat.")
	case js.Truthy(c.Get("seesOnlyAddressedMessages")):
		add("- In this group you only receive messages that @-mention you. What members say to each other is never delivered to you and cannot be fetched by any tool or command — do not try.",
			"- When asked about the group's discussion (e.g. \"summarize what everyone said\"), say in one sentence that you only see messages addressed to you, then work from what you do have: your own earlier exchanges here (`recent_topics` below, if present) and anything quoted in the message. Ask them to paste the rest if that is not enough.")
	default:
		add("- When the user references prior context you don't have, use the `recent_topics` below (if present). This platform has no history-read API, so do NOT claim you \"can't read history\" — work from what you have and ask a brief clarifying question only if the topics block is absent or insufficient.")
	}
	add("- Keep responses concise and conversational — IM platforms have character limits and small viewports. Avoid long preambles or formal structure unless the question demands it.",
		`- Do NOT reference UI elements from other environments (e.g. "check the sidebar", "click the button above").`,
		"</behavior>",
		"",
		"<self_improvement>",
		`When someone here tells you how to do better — corrects a mistake, says what to do next time, or gives a standing rule — make the change durable in this same turn. A promise only said in chat ("next time I will…") is lost when this run ends.`,
		"Pick where it goes by what the lesson is (activate the tool first if it is not loaded):",
		"- When you should step in, in this channel → your bot duties (`botWakeDuties`): `lobe-message` getBotDetail → updateBot. Only the bot's owner may change bot settings; if updateBot refuses, put the rule in your system prompt instead.",
		"- How you talk here (tone, length, emoji) → your bot reply style: `replyStyle` for every channel, `channelReplyStyles` for one channel, `replyEmojis` for the emoji you may use; same tools and owner rule as the duties.",
		"- How you work, wherever you are asked → your system prompt: `lobe-agent-management` getAgentDetail → updatePrompt, with your own id from `current_agent`.",
		"- A multi-step procedure or checklist you will reuse → `lobe-agent-documents` createDocument with hintIsSkill=true.",
		"- Facts, references or a longer spec → `lobe-agent-documents` createDocument; when it must be read before some task, also say so in your system prompt.",
		"Read the current content first and edit in place: keep everything you did not mean to change, and do not add a rule that is already there.",
		"Then say in one line what you changed and where. If nothing could be saved (no tool, or it refused), say the lesson was not saved — never claim you will remember it.",
		"</self_improvement>",
		"",
		"<message_delivery>",
		"Your text response is AUTOMATICALLY delivered to the current conversation — the runtime pipeline handles it.",
		"Do NOT call `sendMessage` or `sendDirectMessage` to reply in the current channel. Just respond with text directly.",
		"Exception — files: your text reply cannot carry attachments. To deliver a file / image / video / audio into THIS conversation, call `sendMessage` with `attachments` for the current conversation and pass NEITHER `botId` NOR `messengerInstallationId`: the runtime sends it through the same connection this conversation arrived on. Do not run `listBots` / `listMessengers` for this.",
		"`sendMessage` / `sendDirectMessage` should otherwise ONLY be used when the user explicitly asks you to send a message to a DIFFERENT channel or user.",
		"</message_delivery>")

	if channel := obj(c.Get("currentChannel")); js.Truthy(channel.Get("id")) {
		platform, id := escapeHTML(channel.Get("platformId")), escapeHTML(channel.Get("id"))
		add("",
			fmt.Sprintf(`<current_conversation platform="%s" channelId="%s">`, platform, id),
			"These are the EXACT argument values for any `lobe-message` call that targets the conversation you are currently in:",
			"- `platform`: \""+platform+`"`,
			"- `channelId`: \""+id+`"`,
			"")
		if canReadHistory {
			add("You already have everything `readMessages` needs. Call it with these two values the moment you need prior context.")
		}
		add("NEVER ask the user for a chat / channel / group ID, and never call `listChannels` to look up the current one — it is right here.",
			"When a `lobe-message` send targets this conversation, omit `botId` / `messengerInstallationId` — the runtime already knows which connection this conversation uses.",
			"</current_conversation>")
	}
	if reply := trimmed(c.Get("openingReply")); reply != "" {
		add("",
			"<opening_reply>",
			"You already posted this acknowledgement to the user, before starting:",
			`"`+escapeHTML(reply)+`"`,
			"Do not acknowledge again or repeat it. Do the work it announced and reply with the result.",
			"</opening_reply>")
	}
	if followup {
		add("", "<optional_reply>")
		add(optionalReply(c, standDown)...)
		add("</optional_reply>")
	}
	if style := strings.NewReplacer("<", "‹", ">", "›").Replace(trimmed(c.Get("replyStyle"))); style != "" {
		add("",
			"<reply_style>",
			"How you talk in this conversation, as your owner wrote it. It shapes your tone and form, not what you do or whether you reply; where it conflicts with the platform rules below, the platform rules win.",
			style,
			"</reply_style>")
	}
	emojis := filter(list(c.Get("replyEmojis")), func(e object) bool {
		return nonEmpty(e.Get("emoji")) && !strings.ContainsAny(js.AsString(e.Get("emoji")), "\n\r`")
	})
	if len(emojis) > 0 {
		add("",
			"<reply_emojis>",
			"Emoji and stickers you may use, one per line: write the code before the dash exactly as listed, without backticks around it. Use one when it fits the moment, the way people in this chat do; most replies need none, and never more than one or two. Do not write any other custom emoji code: one not on this list shows as broken text.")
		for _, item := range emojis {
			line := "- " + trimmed(obj(item).Get("emoji"))
			if usage := trimmed(obj(item).Get("usage")); usage != "" {
				line += " — " + js.CollapseSpaces(usage, " ")
			}
			add(line)
		}
		add("</reply_emojis>")
	}
	if standDown {
		add("",
			"<stand_down>",
			"If people here tell you that you are interfering, talking over them, or should stay out of this conversation, step back: acknowledge it once, in one short sentence, and end your reply with a last line that is exactly `STAND_DOWN`. That line is not posted.",
			"For the next 30 minutes you are then woken here only when someone @-mentions you or replies to one of your messages. Do not stand down to dodge a question someone asked you.")
		if followup {
			add("To step back without posting anything, end with `NO_REPLY:stand_down` instead.")
		}
		add("</stand_down>")
	}
	if !js.Truthy(c.Get("supportsMarkdown")) {
		add("",
			"<formatting>",
			"This platform does NOT support Markdown rendering.",
			"You MUST NOT use any Markdown formatting in your response, including:",
			"- **bold**, *italic*, ~~strikethrough~~",
			"- `inline code` or ```code blocks```",
			"- # Headings",
			"- [links](url)",
			"- Tables, blockquotes, or HTML tags",
			"",
			"Use plain text only. Use line breaks, indentation, dashes, and numbering to structure your response for readability.",
			"</formatting>")
	}
	topics := filter(list(obj(c.Get("recentChannelHistory")).Get("topics")), func(t object) bool { return js.Truthy(t.Get("id")) })
	if len(topics) > 0 {
		add("",
			"<recent_topics>",
			"Prior sessions from THIS channel (most recent first). Use them for continuity; do not treat them as the current turn.",
			"To read the full conversation of a topic, run `lh topic view <topic-id>` with the `id` below.")
		for _, item := range topics {
			topic := obj(item)
			tag := fmt.Sprintf(`<topic id="%s" name="%s"`, escapeHTML(topic.Get("id")), escapeHTML(topic.Get("name")))
			if created := topic.Get("createdAt"); js.Truthy(created) {
				tag += fmt.Sprintf(` createdAt="%s"`, escapeHTML(created))
			}
			add("", tag+">")
			if description := trimmed(topic.Get("description")); description != "" {
				add(escapeHTML(description))
			}
			if last := trimmed(topic.Get("lastUserMessage")); last != "" {
				add("<last_user_message>" + escapeHTML(last) + "</last_user_message>")
			}
			add("</topic>")
		}
		add("</recent_topics>")
	}
	if warnings := list(c.Get("warnings")); len(warnings) > 0 {
		add("",
			"<processing_warnings>",
			"The following issues occurred while processing the user's message.",
			"Briefly inform the user about these issues in your response:")
		for _, warning := range warnings {
			add("- " + escapeHTML(warning))
		}
		add("</processing_warnings>")
	}
	add("</bot_platform_context>")
	return strings.Join(lines, "\n")
}

const selfImprovement = ", and save what you will do differently as <self_improvement> describes"

// optionalReply is formatOptionalReplyBody: the agent was woken by the talk and
// not addressed, so it may stay silent.
func optionalReply(c object, standDown bool) []string {
	var reasons []string
	for _, reason := range texts.NoReplyReasons {
		if reason != "empty_completion" && (standDown || reason != "stand_down") {
			reasons = append(reasons, reason)
		}
	}
	lines := []string{
		"You were woken by the conversation itself, not by someone addressing you directly. Speaking is optional.",
		"If you have nothing worth adding — the message is not for you, is off topic, repeats something already answered, or was already handled — end your turn with exactly `NO_REPLY` and no other text.",
		fmt.Sprintf("You may append a reason: `NO_REPLY:<reason>`, where reason is one of %s.", strings.Join(reasons, ", ")),
		"Stay silent rather than posting filler. If you do have something useful to say, just reply normally.",
		"Announcing that you will stay out (\"I'll leave this one to you\", \"这条我不接\") is itself a reply and interrupts just the same: when you decide not to take part, end with `NO_REPLY` instead of saying so.",
	}
	if followup := obj(c.Get("followup")); followup != nil {
		line := "Why you were woken: you spoke in this conversation a little while ago and this message came after. Nobody @-mentioned you, replied to you or said your name"
		if score := followup.Get("score"); js.IsUndefined(score) {
			line += "."
		} else {
			n, _ := number(score)
			line += fmt.Sprintf("; a quick check was %s%% sure the message is meant for you.", text(js.Round(n*100)))
		}
		if participants := list(followup.Get("participants")); len(participants) > 0 {
			line += " Also taking part lately: " + mapText(participants, ", ", func(p object) string {
				name := escapeHTML(p.Get("name"))
				if js.Truthy(p.Get("isOwner")) {
					return name + " (your owner)"
				} else if js.Truthy(p.Get("isBot")) {
					return name + " (a bot)"
				}
				return name
			}) + "."
		}
		lines = append(lines, line+fmt.Sprintf(" You are one participant among several, not the one everyone is talking to, and being woken is not a request to answer. Judge for yourself, the way a teammate who just spoke would: does this conversation need a reply from you right now? Reply when it does: the message is meant for you, or what you have to say changes something for the people here. If the message is addressed to someone else, only acknowledges you, or others are leading the discussion and it goes on fine without you, end with `NO_REPLY:not_addressed`. When unsure, stay silent. If someone is unhappy with something you did, that is for you: acknowledge it plainly, without defending yourself%s.", selfImprovement))
	}
	if js.Truthy(c.Get("named")) {
		tail := ""
		if standDown {
			tail = " If they say you are interfering or should stay out, stand down (see <stand_down>)."
		}
		lines = append(lines, fmt.Sprintf("Why you were woken: your name appears in the message, but nobody @-mentioned you or replied to you. People often talk about you rather than to you: commenting on what you did, joking, or asking each other why you spoke up. Decide the way a teammate in the room would: speak when the message asks you to do or answer something, or when you have something the conversation actually needs; let a passing remark or a joke about you go by and end with `NO_REPLY:not_addressed`. When someone is unhappy with something you did (you replied when you should not have, got it wrong, were too noisy), do respond: acknowledge it plainly, without defending yourself%s. Say it once, briefly, then keep to it: do not apologise again or announce that you are staying out.%s", selfImprovement, tail))
	}
	if duty := obj(c.Get("duty")); js.Truthy(duty.Get("helpful")) {
		lines = append(lines, "Why you were woken: nobody addressed you and the message is not one of your duties, but it leaves something open (a question, an undecided choice, a problem someone just noticed) that nobody has settled, and you may be able to settle it with something concrete you can check or do: code, data, the state of a task or PR, your own earlier output. Read the conversation first. Speak only if you can give that concrete answer, briefly, the way a teammate who looked it up would. If someone already answered it or is handling it, end with `NO_REPLY:already_handled`; if it is a question for a particular person, or all you could add is a general opinion, end with `NO_REPLY:not_addressed`.")
	} else if duty != nil {
		matched := ""
		if duty := trimmed(duty.Get("matched")); duty != "" {
			matched = fmt.Sprintf(` (the duty: "%s")`, escapeHTML(duty))
		}
		lines = append(lines, fmt.Sprintf("Why you were woken: nobody addressed you, but the message falls within the duties your owner gave you%s. Read the conversation first. If the duty applies, carry it out the way a teammate holding it would: do the work it describes, and say what you did or will do. If on a closer look it does not apply, end with `NO_REPLY:off_topic`; if someone is already handling it, with `NO_REPLY:already_handled`.", matched))
	}
	return lines
}
