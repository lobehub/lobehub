import { getAllScopePermissions } from '@/utils/rbac';

import { requireAnyPermissionWithApiKeyScope } from '../middleware/permission-check';

/** Calling a model spends credits: members need model-invoke, API keys `model:invoke`. */
export const requireGatewayInvoke = requireAnyPermissionWithApiKeyScope(
  getAllScopePermissions('AI_MODEL_INVOKE'),
  'model:invoke',
  'You do not have permission to invoke models',
);

/** Listing models: `model:read`, or a key issued for `model:invoke` that has to pick one. */
export const requireGatewayList = requireAnyPermissionWithApiKeyScope(
  getAllScopePermissions('AI_MODEL_READ'),
  'model:read',
  'You do not have permission to view models',
  { legacyApiKeyScopes: ['model:invoke'] },
);
