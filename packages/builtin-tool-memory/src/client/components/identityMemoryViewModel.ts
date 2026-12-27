import dayjs from 'dayjs';

import type { AddIdentityMemoryParams, UpdateIdentityMemoryParams } from '../../types';
import { asText, asTextList, toPercent } from './memoryArgs';

export interface IdentityMemoryViewModel {
  confidence?: number;
  description?: string;
  details?: string;
  /** When the identity fact was observed, formatted when parseable. */
  episodicDate?: string;
  /** Whether the identity-specific layer has anything worth its own sections. */
  hasIdentityContent: boolean;
  identityType?: string;
  /** Nothing to show at all — the card renders nothing in this case. */
  isEmpty: boolean;
  labels: string[];
  relationship?: string;
  role?: string;
  /** The quote the model leaned on; shown so a wrong inference is easy to spot. */
  sourceEvidence?: string;
  summary?: string;
  tags: string[];
  title?: string;
}

/** The `set` payload of an update has the same shape as an add, only nullable. */
type IdentityPayload = AddIdentityMemoryParams | UpdateIdentityMemoryParams['set'] | undefined;

const formatEpisodicDate = (value: unknown) => {
  const text = asText(value);
  if (!text) return undefined;

  const moment = dayjs(text);
  // Models emit free-form dates here often enough that an unparseable value has to
  // survive as-is rather than render "Invalid Date".
  return moment.isValid() ? moment.format('YYYY-MM-DD') : text;
};

/**
 * Derive everything an identity card renders, from either an add or the `set` half
 * of an update. See {@link asText} for why every field is treated as untrusted.
 */
export const getIdentityMemoryViewModel = (data?: IdentityPayload): IdentityMemoryViewModel => {
  const { summary, details, tags, title, withIdentity } = data || {};
  const {
    description,
    episodicDate,
    extractedLabels,
    relationship,
    role,
    scoreConfidence,
    sourceEvidence,
    type,
  } = withIdentity || {};

  const safeDescription = asText(description);
  const safeRole = asText(role);
  const safeEvidence = asText(sourceEvidence);
  const safeEpisodicDate = formatEpisodicDate(episodicDate);
  const confidence = toPercent(scoreConfidence);
  const safeTags = asTextList(tags);
  const safeSummary = asText(summary);
  const safeDetails = asText(details);
  const safeTitle = asText(title);

  const hasIdentityContent =
    !!safeDescription ||
    !!safeRole ||
    !!safeEvidence ||
    !!safeEpisodicDate ||
    confidence !== undefined;

  return {
    confidence,
    description: safeDescription,
    details: safeDetails,
    episodicDate: safeEpisodicDate,
    hasIdentityContent,
    identityType: asText(type),
    isEmpty: !safeSummary && !safeDetails && !safeTags.length && !safeTitle && !hasIdentityContent,
    labels: asTextList(extractedLabels),
    relationship: asText(relationship),
    role: safeRole,
    sourceEvidence: safeEvidence,
    summary: safeSummary,
    tags: safeTags,
    title: safeTitle,
  };
};
