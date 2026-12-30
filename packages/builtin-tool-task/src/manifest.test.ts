import { describe, expect, it } from 'vitest';

import { TaskManifest } from './manifest';
import { TaskApiName } from './types';

describe('TaskManifest Work semantics', () => {
  it('keeps goal orchestration outside the task tool scope', () => {
    const createTask = TaskManifest.api.find((api) => api.name === TaskApiName.createTask);

    expect(TaskManifest.api.some((api) => api.name === TaskApiName.createGoal)).toBe(false);
    expect(createTask?.work).toEqual({ action: 'create', resourceType: 'task' });
  });
});

describe('TaskManifest human assignee (assigneeUserId)', () => {
  const findApi = (name: string) => TaskManifest.api.find((api) => api.name === name);
  const props = (name: string) =>
    (findApi(name)?.parameters as { properties: Record<string, unknown> }).properties;

  it('accepts a workspace member id on createTask and each createTasks item', () => {
    expect(props(TaskApiName.createTask).assigneeUserId).toMatchObject({ type: 'string' });

    const items = (props(TaskApiName.createTasks).tasks as { items: { properties: any } }).items;
    expect(items.properties.assigneeUserId).toMatchObject({ type: 'string' });
  });

  it('lets editTask set or clear the member assignee', () => {
    expect(props(TaskApiName.editTask).assigneeUserId).toMatchObject({
      type: ['string', 'null'],
    });
  });

  it('exposes listWorkspaceMembers so ids are resolved instead of guessed', () => {
    const api = findApi(TaskApiName.listWorkspaceMembers);
    expect(api).toBeDefined();
    // Bounded directory: an optional narrowing query and a page cap, nothing required.
    expect(api?.parameters).toMatchObject({
      properties: { limit: { type: 'number' }, query: { type: 'string' } },
      required: [],
      type: 'object',
    });
    // The client path has no IM identities, so the contract only promises them where available.
    expect(api?.description).toContain('where available');
    // Read-only: must not register a Work entity.
    expect(api?.work).toBeUndefined();
    // The assignee params point the model at the resolver.
    expect(String((props(TaskApiName.createTask).assigneeUserId as any).description)).toContain(
      'listWorkspaceMembers',
    );
  });
});

describe('TaskManifest identifier examples', () => {
  it('shows the identifier format tasks really get (T-1), never TASK-1', () => {
    // Models copy the example verbatim; "TASK-2" never resolves, so every call
    // written from it answered "Task not found".
    const text = JSON.stringify(TaskManifest);

    expect(text).not.toMatch(/TASK-\d/);
    expect(text).toMatch(/\bT-1\b/);
  });
});

describe('stable task references', () => {
  it('keeps parameter names and teaches stable ids at every ref input', () => {
    for (const api of TaskManifest.api) {
      const properties = (
        api.parameters as { properties: Record<string, { description?: string }> }
      ).properties;
      for (const key of [
        'identifier',
        'parentIdentifier',
        'identifiers',
        'addDependencies',
        'removeDependencies',
      ]) {
        const property = properties[key];
        if (property) expect(property.description).toContain('prefer stable ids');
      }
    }
  });
});

describe('TaskManifest discoverability', () => {
  it('names scheduling in meta.description, the only text models see before activation', () => {
    // A user asked a fresh agent "can you set up a scheduled task?". The available-tools
    // list only showed "Create, list, edit, comment on, and delete tasks", so the model
    // activated lobe-agent-management instead and answered that scheduling was unsupported.
    const { description } = TaskManifest.meta;

    expect(description).toMatch(/schedul/i);
    expect(description).toMatch(/cron/);
    expect(description).toMatch(/recurring|periodic/);
    expect(TaskManifest.api.some((api) => api.name === TaskApiName.setTaskSchedule)).toBe(true);
  });
});
