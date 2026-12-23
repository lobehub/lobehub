// OSS default: no admin role concept. Cloud overrides this with the real
// workspace-role lookup (admin role only, owners excluded).
export const useIsWorkspaceAdmin = (): boolean => false;
