import { formatContextSelections } from '@lobechat/prompts';
import { ComposerUserMessageMetadataSchema, type ContextSelection } from '@lobechat/types';

import { isMcpAppsEnabled } from '@/server/services/mcp/featureGate';

import { invalid } from './state';

/**
 * Materialize composer-owned content on the selected user row only. Never
 * resolve arbitrary message or page IDs supplied by a client. In particular,
 * local snapshots are observations from the composer, never dispatch receipts.
 */
export function composerContent(userId: string) {
  let apps: Promise<boolean> | undefined;
  return async (prompt: string, metadata: unknown) => {
    if (
      !metadata ||
      typeof metadata !== 'object' ||
      !(
        'contextSelections' in metadata ||
        'pageSelections' in metadata ||
        'localSystemToolSnapshots' in metadata
      )
    )
      return prompt;
    const parsed = ComposerUserMessageMetadataSchema.safeParse(metadata);
    if (!parsed.success) invalid();
    const { contextSelections, pageSelections, localSystemToolSnapshots } = parsed.data;
    const selections: ContextSelection[] = contextSelections?.length
      ? [...contextSelections]
      : (pageSelections ?? []).map(({ startLine, endLine, ...item }) => ({
          ...item,
          source: 'page',
          lineRange:
            startLine === undefined ? undefined : { startLine, endLine: endLine ?? startLine },
        }));
    for (const snapshot of localSystemToolSnapshots ?? []) {
      selections.push({
        id: snapshot.snapshotId,
        source: 'text',
        title: 'Local snapshot supplied by the user',
        content: JSON.stringify({
          api: snapshot.apiName,
          arguments: snapshot.arguments,
          capturedAt: snapshot.capturedAt,
          success: snapshot.success,
          content: snapshot.content,
        }),
      });
    }
    if (!selections.length) return prompt;
    const enableApps =
      selections.some((s) => s.source === 'mcpApp') && (await (apps ??= isMcpAppsEnabled(userId)));
    const replies = selections.filter((s) => s.source === 'message');
    const attached = selections.filter(
      (s) => s.source !== 'message' && (s.source !== 'mcpApp' || enableApps),
    );
    return [formatContextSelections(replies), prompt, formatContextSelections(attached)]
      .filter(Boolean)
      .join('\n\n');
  };
}
