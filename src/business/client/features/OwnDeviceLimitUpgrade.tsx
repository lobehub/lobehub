interface OwnDeviceLimitUpgradeProps {
  /** Which pool is full: the user's own devices, or the active workspace's. */
  scope: 'personal' | 'workspace';
  /** Button size when the upgrade action is rendered as a button (default `'small'`). */
  size?: 'large' | 'middle' | 'small';
}

/**
 * The way out of a full own-device pool (`OwnDeviceLimitReached`), shown next
 * to the refusal. The open-source build sets no device limit, so it renders
 * nothing; a deployment that sells plans overrides the module through its own
 * `@/business/...` mapping to offer an upgrade.
 */
const OwnDeviceLimitUpgrade = (_props: OwnDeviceLimitUpgradeProps) => null;

export default OwnDeviceLimitUpgrade;
