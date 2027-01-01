import { type PhoneUseApiNameType } from '@lobechat/builtin-tool-phone-use';

import { ensureElectronIpc } from '@/utils/electron/ipc';

export const electronPhoneUseService = {
  call: (apiName: PhoneUseApiNameType, args: Record<string, unknown> = {}) =>
    ensureElectronIpc().phoneUse.call({ apiName, args }),
  openPermissionGuide: (permission: 'accessibility' | 'screen') =>
    ensureElectronIpc().phoneUse.openPermissionGuide(permission),
};
