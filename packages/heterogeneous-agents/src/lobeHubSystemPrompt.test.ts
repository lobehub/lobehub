import { describe, expect, it } from 'vitest';

import {
  buildHeterogeneousSystemPrompt,
  computerUsePrompt,
  formatRunIdentityContext,
  lobeHubIdentityPrompt,
  persistentTerminalPrompt,
  remoteViewerFilePrompt,
  shareVisitorContextPrompt,
} from './lobeHubSystemPrompt';

describe('buildHeterogeneousSystemPrompt', () => {
  it("tells an ordinary run where it runs and how to show files, then the agent's core instruction", () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', { systemRole: '  Answer in Chinese.\n' }),
    ).toBe(
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${persistentTerminalPrompt}\n\nAnswer in Chinese.`,
    );
  });

  it('keeps the identity line and file rule for an agent without a core instruction', () => {
    const base = `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${persistentTerminalPrompt}`;
    expect(buildHeterogeneousSystemPrompt('claude-code')).toBe(base);
    expect(buildHeterogeneousSystemPrompt('claude-code', { systemRole: '   ' })).toBe(base);
  });

  it('tells every run to upload files instead of pasting local paths', () => {
    expect(remoteViewerFilePrompt).toContain('lh file upload <path> --json');
    expect(remoteViewerFilePrompt).toContain('![short description](url)');
  });

  it('tells every run that computer use is a CLI in its shell, not missing MCP tools', () => {
    expect(buildHeterogeneousSystemPrompt('claude-code')).toContain(computerUsePrompt);
    // Claude Code's own instructions tie computer use to these tools; without them it
    // concluded it could not use the computer although `auv` was on the machine.
    expect(computerUsePrompt).toContain('mcp__computer-use__*');
    expect(computerUsePrompt).toContain('LOBEHUB_COMPUTER_USE');
    // The implementation's name means nothing to the user; the prompt neither uses it as
    // the feature's name nor lets the agent repeat it.
    expect(computerUsePrompt).not.toMatch(/\bAUV\b/);
    expect(computerUsePrompt).toContain('never name the executable');
    expect(computerUsePrompt).toContain('invoke --help');
    // Captures are files; the agent must open the image rather than guess from metadata.
    expect(computerUsePrompt).toContain('open that file');
  });

  it('tells every run to drive interactive and long-running programs through lh term', () => {
    expect(buildHeterogeneousSystemPrompt('claude-code')).toContain(persistentTerminalPrompt);
    for (const command of [
      'lh term new',
      'lh term read',
      'lh term send',
      'lh term wait',
      'lh term attach',
      'lh term kill',
    ]) {
      expect(persistentTerminalPrompt).toContain(command);
    }
    // A person takes over from their phone or laptop, not this machine's keyboard.
    expect(persistentTerminalPrompt).toContain('lh device exec -t');
    // Secrets go into the session, never through the chat.
    expect(persistentTerminalPrompt).toContain('never ask them to paste a secret into the chat');
  });

  it('sends nothing to an agent that runs on its own system prompt alone', () => {
    expect(buildHeterogeneousSystemPrompt('codex', { systemRole: 'Answer.' })).toBeUndefined();
  });
});

describe('shareVisitorContextPrompt', () => {
  it('says the writer is a visitor, not the owner, and how to deliver files', () => {
    expect(shareVisitorContextPrompt).toContain('not the owner of this machine');
    expect(shareVisitorContextPrompt).toContain('lh work create --file <path>');
  });
});

describe('formatRunIdentityContext', () => {
  it('names the topic, agent and workspace and the env vars that carry them', () => {
    const context = formatRunIdentityContext({
      agentId: 'agt_OkjJiXev6Vo5',
      topicId: 'tpc_uEKm2Nhn25ZJ',
      workspaceId: 'mN7DPV5fbTbrFEET',
    });

    expect(context).toBe(
      '<lobehub_run topic_id="tpc_uEKm2Nhn25ZJ" agent_id="agt_OkjJiXev6Vo5" workspace_id="mN7DPV5fbTbrFEET" />\n' +
        'The ids above identify the LobeHub conversation (topic) this message belongs to, you, the agent answering it and the workspace the conversation belongs to. ' +
        'They are the values of `LOBEHUB_TOPIC_ID`, `LOBEHUB_AGENT_ID`, `LOBEHUB_WORKSPACE_ID` in your environment, so use them directly instead of looking yourself up.',
    );
  });

  it('leaves out an id the run does not carry rather than naming its variable', () => {
    const context = formatRunIdentityContext({ topicId: 'tpc_1', workspaceId: null });

    expect(context).toContain('<lobehub_run topic_id="tpc_1" />');
    expect(context).toContain('identify the LobeHub conversation (topic) this message belongs to.');
    expect(context).not.toContain('LOBEHUB_AGENT_ID');
    expect(context).not.toContain('LOBEHUB_WORKSPACE_ID');
  });

  it('adds nothing without a topic id', () => {
    expect(formatRunIdentityContext(undefined)).toBeUndefined();
    expect(formatRunIdentityContext({ agentId: 'agt_1', topicId: '  ' })).toBeUndefined();
  });

  it('escapes attribute values', () => {
    expect(formatRunIdentityContext({ topicId: 'tpc_"<x>&' })).toContain(
      'topic_id="tpc_&quot;&lt;x&gt;&amp;"',
    );
  });
});
