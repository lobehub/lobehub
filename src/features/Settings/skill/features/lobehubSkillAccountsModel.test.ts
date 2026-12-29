import { describe, expect, it } from 'vitest';

import { getManageableAccounts, shouldListAccounts } from './lobehubSkillAccountsModel';

const one = [{ id: 'a', name: 'Work' }];
const two = [...one, { id: 'b', name: 'Home' }];

describe('lobehubSkillAccountsModel', () => {
  it('lists one account only where another can be connected', () => {
    expect(shouldListAccounts(one, true)).toBe(true);
    // An older Market: the page looks as before
    expect(shouldListAccounts(one, false)).toBe(false);
    expect(shouldListAccounts(two, false)).toBe(true);
    expect(shouldListAccounts(undefined, true)).toBe(false);
  });

  it('manages the accounts of the own connection only', () => {
    expect(getManageableAccounts({ accounts: two, isConnected: true })).toBe(two);
    expect(getManageableAccounts({ accounts: two, isConnected: false })).toBeUndefined();
    expect(getManageableAccounts({ accounts: [], isConnected: true })).toBeUndefined();
    expect(getManageableAccounts({ isConnected: true })).toBeUndefined();
    expect(
      getManageableAccounts({ accounts: two, isConnected: true, reference: {} as never }),
    ).toBeUndefined();
  });
});
