import { getCacheScope, isScopeTrusted } from '@/libs/swr/useCacheScope';
import type { ImageGenerationTopic } from '@/types/generation';

export type TopicCoverNamespace = 'image' | 'music' | 'video';

export interface TopicCoverState {
  generationTopics: Pick<ImageGenerationTopic, 'coverUrl' | 'id'>[];
  refreshGenerationTopics: () => Promise<void>;
}

const refreshingLists = new Set<string>();
const signingDatePattern = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

function isExpiredSignedCover(url: string): boolean {
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return false;
  }

  const signedAt = params.get('X-Amz-Date');
  const lifetime = Number(params.get('X-Amz-Expires'));
  if (!params.has('X-Amz-Signature') || !signedAt || !signingDatePattern.test(signedAt))
    return false;
  if (!Number.isInteger(lifetime) || lifetime <= 0) return false;

  const start = Date.parse(signedAt.replace(signingDatePattern, '$1-$2-$3T$4:$5:$6Z'));
  return Date.now() >= start + lifetime * 1000;
}

export async function refreshExpiredTopicCover(
  namespace: TopicCoverNamespace,
  getState: () => TopicCoverState,
  topicId: string,
  url: string,
) {
  if (!isExpiredSignedCover(url) || !isScopeTrusted()) return;

  const key = `${namespace}:${getCacheScope()}`;
  if (refreshingLists.has(key)) return;

  const { generationTopics, refreshGenerationTopics } = getState();
  if (!generationTopics.some((topic) => topic.id === topicId && topic.coverUrl === url)) return;

  refreshingLists.add(key);
  try {
    await refreshGenerationTopics();
  } finally {
    refreshingLists.delete(key);
  }
}
