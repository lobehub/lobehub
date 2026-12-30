import { UserMemoryContextObjectType, UserMemoryContextSubjectType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { formatMemorySearchResults } from './formatSearchResults';

describe('formatMemorySearchResults', () => {
  const baseContextFields = {
    capturedAt: new Date('2024-01-01'),
    firstSeenAt: null,
    lastEvidenceAt: null,
    nextSteps: null,
    now: null,
    openQuestions: null,
    synthesizedAt: null,
    userMemoryId: null,
  };

  const basePreferenceFields = {
    appliesToEntityId: null,
    capturedAt: new Date('2024-01-01'),
    evidenceCount: 1,
    evidenceSource: null,
    holderEntityId: null,
    lastEvidenceAt: null,
    scope: null,
  };

  it('should return empty results message when no memories found', () => {
    const result = formatMemorySearchResults({
      query: 'test query',
      results: {
        activities: [],
        contexts: [],
        preferences: [],
      },
    });

    expect(result).toMatchSnapshot();
  });

  it('should format context memories with full content', () => {
    const result = formatMemorySearchResults({
      query: 'project',
      results: {
        activities: [],
        contexts: [
          {
            ...baseContextFields,
            accessedAt: new Date('2024-01-01'),
            associatedObjects: [{ name: 'React', type: UserMemoryContextObjectType.Application }],
            associatedSubjects: [{ name: 'John', type: UserMemoryContextSubjectType.Person }],
            createdAt: new Date('2024-01-01'),
            currentStatus: 'in-progress',
            description: 'Building a new web application',
            id: 'ctx-1',
            metadata: null,
            scoreImpact: 8,
            scoreUrgency: 7,
            tags: ['frontend', 'react'],
            title: 'Web App Project',
            type: 'project',
            updatedAt: new Date('2024-01-01'),
            userMemoryIds: null,
          },
        ],
        preferences: [],
      },
    });

    expect(result).toMatchSnapshot();
  });

  it('should format activity memories with scheduling and feedback details', () => {
    const result = formatMemorySearchResults({
      query: 'meeting',
      results: {
        activities: [
          {
            accessedAt: new Date('2024-01-01'),
            associatedLocations: [],
            associatedObjects: [],
            associatedSubjects: [],
            capturedAt: new Date('2024-01-01'),
            createdAt: new Date('2024-01-01'),
            dossierId: null,
            endsAt: new Date('2024-01-01T11:00:00Z'),
            feedback: 'Great alignment',
            id: 'act-1',
            injectable: true,
            metadata: null,
            narrative: 'Covered Q1 roadmap and risks',
            notes: 'Share slides after the call',
            startsAt: new Date('2024-01-01T10:00:00Z'),
            status: 'scheduled',
            tags: ['meeting', 'Q1'],
            timezone: 'UTC',
            type: 'meeting',
            updatedAt: new Date('2024-01-01'),
            userMemoryId: null,
          },
        ],
        contexts: [],
        preferences: [],
      },
    });

    expect(result).toMatchSnapshot();
  });

  it('should format preference memories with full content', () => {
    const result = formatMemorySearchResults({
      query: 'code style',
      results: {
        activities: [],
        contexts: [],
        preferences: [
          {
            ...basePreferenceFields,
            accessedAt: new Date('2024-01-01'),
            conclusionDirectives: 'Always use TypeScript strict mode',
            createdAt: new Date('2024-01-01'),
            id: 'pref-1',
            metadata: null,
            scorePriority: 10,
            suggestions: 'Consider adding eslint rules',
            tags: ['typescript', 'code-quality'],
            type: 'coding-standard',
            updatedAt: new Date('2024-01-01'),
            userMemoryId: null,
          },
        ],
      },
    });

    expect(result).toMatchSnapshot();
  });

  it('should format mixed results with all memory types', () => {
    const result = formatMemorySearchResults({
      query: 'work',
      results: {
        activities: [],
        contexts: [
          {
            ...baseContextFields,
            accessedAt: new Date('2024-01-01'),
            associatedObjects: null,
            associatedSubjects: null,
            createdAt: new Date('2024-01-01'),
            currentStatus: null,
            description: 'Context description',
            id: 'ctx-1',
            metadata: null,
            scoreImpact: null,
            scoreUrgency: null,
            tags: null,
            title: 'Context Title',
            type: null,
            updatedAt: new Date('2024-01-01'),
            userMemoryIds: null,
          },
        ],
        preferences: [
          {
            ...basePreferenceFields,
            accessedAt: new Date('2024-01-01'),
            conclusionDirectives: 'Directive',
            createdAt: new Date('2024-01-01'),
            id: 'pref-1',
            metadata: null,
            scorePriority: null,
            suggestions: null,
            tags: null,
            type: null,
            updatedAt: new Date('2024-01-01'),
            userMemoryId: null,
          },
        ],
      },
    });

    expect(result).toMatchSnapshot();
  });

  it('should handle null and undefined values gracefully', () => {
    const result = formatMemorySearchResults({
      query: 'test',
      results: {
        activities: [],
        contexts: [
          {
            ...baseContextFields,
            accessedAt: new Date('2024-01-01'),
            associatedObjects: null,
            associatedSubjects: null,
            createdAt: new Date('2024-01-01'),
            currentStatus: null,
            description: null,
            id: 'ctx-1',
            metadata: null,
            scoreImpact: null,
            scoreUrgency: null,
            tags: null,
            title: null,
            type: null,
            updatedAt: new Date('2024-01-01'),
            userMemoryIds: null,
          },
        ],
        preferences: [],
      },
    });

    expect(result).toMatchSnapshot();
  });
});
