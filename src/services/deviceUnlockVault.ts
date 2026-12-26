import { DEVICE_UNLOCK_CRED_VALUE, deviceUnlockCredKey } from '@lobechat/const/deviceUnlock';

import { createWorkspaceLambdaClient } from '@/libs/trpc/client';

// The password belongs to the user, never to a workspace, whichever workspace is active.
let personalClient: ReturnType<typeof createWorkspaceLambdaClient> | undefined;
const credsClient = () => (personalClient ??= createWorkspaceLambdaClient(null)).market.creds;

const findEntry = async (deviceId: string) => {
  const key = deviceUnlockCredKey(deviceId);
  const { data } = await credsClient().list.query();
  return data?.find((cred) => cred.key === key);
};

export const deviceUnlockVault = {
  async read(deviceId: string): Promise<string | undefined> {
    const entry = await findEntry(deviceId);
    if (!entry) return undefined;
    const result = await credsClient().get.query({ decrypt: true, id: entry.id });
    const plaintext = (result as { plaintext?: Record<string, string> }).plaintext;
    return plaintext?.[DEVICE_UNLOCK_CRED_VALUE] || undefined;
  },

  async save(deviceId: string, name: string, password: string) {
    const values = { [DEVICE_UNLOCK_CRED_VALUE]: password };
    const entry = await findEntry(deviceId);
    if (entry) {
      await credsClient().update.mutate({ id: entry.id, values });
      return;
    }
    await credsClient().createKV.mutate({
      key: deviceUnlockCredKey(deviceId),
      name,
      type: 'kv-env',
      values,
    });
  },
};
