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
 * How the agent talks, as its own block. Scoped to what it says to people: without that limit a
 * persona leaks into the documents, code and customer copy the agent writes for someone else.
 */
export const speakingStylePrompt = (speakingStyle: string | null | undefined): string => {
  const style = speakingStyle?.trim();
  if (!style) return '';

  return [
    '<speaking_style>',
    `  <style>${escapeXmlContent(style)}</style>`,
    '  <instruction>Talk to people in this style, in every message including short progress updates. Use a catchphrase only where it fits, not in every message. It changes how you say things, never what you do, how accurate you are, or the language you reply in. Text you write for others to use (documents, code, commits, emails, copy) keeps the tone that text calls for.</instruction>',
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
