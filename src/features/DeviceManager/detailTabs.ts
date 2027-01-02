const DETAIL_TABS = ['overview', 'files', 'monitoring', 'connect', 'terminal'] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];

interface DetailTabAccess {
  /** The caller may operate the device, which the terminal requires. */
  canOperate: boolean;
  /** This build provides the managed device Connect tab. */
  showConnect: boolean;
}

/**
 * The tab `?tab=` names, if the caller may see it. The terminal hands over a
 * shell on the machine, so it exists only for a caller allowed to operate the
 * device; the Connect tab only in builds that provide it. A link to a tab the
 * caller cannot see opens the overview.
 */
export const resolveDetailTab = (
  value: string | null,
  { canOperate, showConnect }: DetailTabAccess,
): DetailTab => {
  if (!value || !(DETAIL_TABS as readonly string[]).includes(value)) return 'overview';
  if (value === 'terminal' && !canOperate) return 'overview';
  if (value === 'connect' && !showConnect) return 'overview';
  return value as DetailTab;
};
