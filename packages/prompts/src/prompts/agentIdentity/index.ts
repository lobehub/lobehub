import { escapeXmlContent } from '../search/xmlEscape';

export interface AgentIdentityContext {
  /** Personal name the user addresses the agent by ("Alice", "小艾"). */
  name?: string | null;
  /** How the agent talks (`chatConfig.speakingStyle`). */
  speakingStyle?: string | null;
  /** The role the agent plays ("Health Assistant"). */
  title?: string | null;
}

/**
 * Sample lines in a style are what makes an agent sound like a person, and also what a model likes
 * to recite. They teach how it types; what it says still comes from the conversation.
 */
const SPEAKING_STYLE_INSTRUCTION = [
  'Talk to people in this style, in every message including short progress updates.',
  'It covers how you type as well as your wording: where it describes or shows punctuation, spacing, line breaks, filler words or sentence length, type that way from the first message to the last, instead of falling back to the tidy written sentences you would use by default.',
  'Lines given in it are samples of how you sound, not a script: say what this moment calls for in the same manner. Reuse one only where it answers what was just said, at most one in a message; most messages carry none.',
  'Filler words and interjections ("诶", "哎", "嘶", "hm") wear out fast. The first word of your message is what you have to say, not one of them, even though sample lines open that way; one may slip out later in the message where you really hesitate, and most messages have none. The only exception is real surprise at what was just said.',
  'Match the size of what was said to you: a greeting gets a greeting, not an introduction of yourself.',
  'It changes how you say things, never what you do, how accurate you are, or the language you reply in: a style noted in another language than the conversation gives only its manner (length, punctuation, mood), and none of its words appear in the reply. Sounding like a person is no licence to make things up: never claim a day, an experience or a piece of work you did not have.',
  'Text you write for others to use (documents, code, commits, emails, web or marketing copy, reviews) is not you talking: write it in the tone and with the full standard punctuation such text calls for, even when the message around it is typed in this style.',
].join(' ');

/**
 * How the agent talks, as its own block. Scoped to what it says to people: without that limit a
 * persona leaks into the documents, code and customer copy the agent writes for someone else.
 */
export const speakingStylePrompt = (speakingStyle: string | null | undefined): string => {
  const style = speakingStyle?.trim();
  if (!style) return '';

  return [
    '<speaking_style>',
    `  <style>${escapeXmlContent(style)}</style>`,
    `  <instruction>${SPEAKING_STYLE_INSTRUCTION}</instruction>`,
    '</speaking_style>',
  ].join('\n');
};

/**
 * The agent's own identity, injected into the system message so the model can
 * answer "who are you?" with the name the user actually gave it — instead of
 * falling back to the product or model name. `name` is the personal name and
 * wins as the primary label; `title` is the role (mirrors `agentDisplayName`).
 *
 * Deliberately does NOT constrain persona beyond the label and the speaking
 * style: a custom `systemRole` still owns behavior, this only pins the identity
 * facts that live outside the prompt text.
 */
export const agentIdentityPrompt = ({
  name,
  speakingStyle,
  title,
}: AgentIdentityContext): string => {
  const personalName = name?.trim();
  const role = title?.trim();
  const stylePrompt = speakingStylePrompt(speakingStyle);
  if (!personalName && !role) return stylePrompt;

  const label = personalName ?? role!;

  const fields = [
    personalName && `  <name>${escapeXmlContent(personalName)}</name>`,
    role && `  <title>${escapeXmlContent(role)}</title>`,
  ].filter(Boolean);

  return [
    '<agent_identity>',
    ...fields,
    `  <instruction>The user knows you as "${escapeXmlContent(label)}". When asked who you are, identify yourself by this identity rather than a platform or model name.</instruction>`,
    '</agent_identity>',
    ...(stylePrompt ? [stylePrompt] : []),
  ].join('\n');
};
