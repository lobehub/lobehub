import { BrandLoading, LobeHubText } from '@lobehub/ui/brand';
import * as stylex from '@stylexjs/stylex';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { isCustomBranding } from '@/const/version';

import ContentLoading from '../ContentLoading';

const DARK = ':is([data-theme="dark"] *)';

const styles = stylex.create({
  brand: {
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
    color: 'var(--brand-text-color)',
    opacity: 0.6,
  },
  brandLogo: {
    display: 'block',
    color: 'inherit',
  },
  compact: {
    height: 'auto',
    minHeight: '360px',
  },
  container: {
    '--brand-text-color': {
      default: 'var(--colorText, #1f1f1f)',
      [DARK]: 'var(--colorText, #f0f0f0)',
    },
    '--brand-muted-color': {
      default: 'var(--colorTextSecondary, #8c8c8c)',
      [DARK]: 'var(--colorTextSecondary, #a6a6a6)',
    },
    '--brand-border-color': {
      default: 'var(--colorBorder, #d9d9d9)',
      [DARK]: 'var(--colorBorder, #424242)',
    },
    '--brand-tag-bg': {
      default: 'var(--colorFillTertiary, rgb(0 0 0 / 4%))',
      [DARK]: 'var(--colorFillTertiary, rgb(255 255 255 / 8%))',
    },
    'display': 'flex',
    'flexDirection': 'column',
    'gap': '12px',
    'alignItems': 'center',
    'justifyContent': 'center',
    'width': '100%',
    'height': stylex.firstThatWorks('100dvh', '100vh'),
  },
  debug: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '4px',
    padding: '16px',
  },
  debugCode: {
    fontFamily:
      "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  },
  debugHint: { fontSize: '12px', color: 'var(--brand-muted-color)' },
  debugRow: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    fontSize: '12px',
    color: 'var(--brand-muted-color)',
  },
  debugTag: {
    display: 'inline-flex',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: '6px',
    backgroundColor: 'var(--brand-tag-bg)',
    backgroundImage: 'none',
  },
  debugTagCode: {
    color: 'var(--brand-text-color)',
  },
});

interface BrandTextLoadingProps {
  debugId: string;
  /**
   * When rendered inside a flex-centered container (such as `AuthContainer`),
   * `100dvh` causes the container to collapse when the lazy route resolves (CLS).
   * Pass `fullScreen={false}` to reserve a compact height instead.
   */
  fullScreen?: boolean;
}

const BrandTextLoading = ({ debugId, fullScreen = true }: BrandTextLoadingProps) => {
  const containerProps = stylex.props(styles.container, !fullScreen && styles.compact);

  if (isCustomBranding)
    return (
      <div {...containerProps}>
        <ContentLoading />
      </div>
    );

  const showDebug = process.env.NODE_ENV === 'development' && debugId;

  return (
    <div {...containerProps}>
      <div aria-label="Loading" role="status" {...stylex.props(styles.brand)}>
        <BrandLoading
          className={stylex.props(styles.brandLogo).className}
          size={ICON_DISPLAY_SIZE.md}
          text={LobeHubText}
        />
      </div>
      {showDebug && (
        <div {...stylex.props(styles.debug)}>
          <div {...stylex.props(styles.debugRow)}>
            <code {...stylex.props(styles.debugCode)}>Debug ID:</code>
            <span {...stylex.props(styles.debugTag)}>
              <code {...stylex.props(styles.debugCode, styles.debugTagCode)}>{debugId}</code>
            </span>
          </div>
          <div {...stylex.props(styles.debugHint)}>only visible in development</div>
        </div>
      )}
    </div>
  );
};

export default BrandTextLoading;
