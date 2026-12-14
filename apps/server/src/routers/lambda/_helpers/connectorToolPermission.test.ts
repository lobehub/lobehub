import { describe, expect, it } from 'vitest';

import {
  connectorToolAsksByDefault,
  resolveConnectorToolPermission,
} from './connectorToolPermission';

describe('resolveConnectorToolPermission', () => {
  it('maps a declared approval policy to needs_approval', () => {
    expect(resolveConnectorToolPermission('required')).toBe('needs_approval');
    expect(resolveConnectorToolPermission('always')).toBe('needs_approval');
  });

  it('leaves a tool that declares nothing on auto by default', () => {
    expect(resolveConnectorToolPermission(undefined)).toBe('auto');
    expect(resolveConnectorToolPermission('never')).toBe('auto');
  });

  it('asks for approval whatever the tool declares when askByDefault is set', () => {
    expect(resolveConnectorToolPermission(undefined, { askByDefault: true })).toBe(
      'needs_approval',
    );
    expect(resolveConnectorToolPermission('never', { askByDefault: true })).toBe('needs_approval');
  });
});

describe('connectorToolAsksByDefault', () => {
  it.each(['write', 'update', 'delete'] as const)(
    'asks for a user-defined connector %s tool',
    (crudType) => {
      expect(connectorToolAsksByDefault({ sourceType: 'custom' }, crudType)).toBe(true);
    },
  );

  it('keeps a user-defined connector read tool on auto', () => {
    expect(connectorToolAsksByDefault({ sourceType: 'custom' }, 'read')).toBe(false);
  });

  it("keeps an agent eval's mock connection tools on auto", () => {
    expect(
      connectorToolAsksByDefault(
        { metadata: { agentEval: { datasetId: 'ds_1' } }, sourceType: 'custom' },
        'write',
      ),
    ).toBe(false);
  });

  it.each(['builtin', 'marketplace', null, undefined])(
    'keeps the listing policy for a %s connector',
    (sourceType) => {
      expect(connectorToolAsksByDefault({ sourceType }, 'write')).toBe(false);
    },
  );
});
