import type { IconType } from '@lobehub/icons';
import { BotIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import { memo } from 'react';

/**
 * The brand of an external agent a person registered themselves: it has no logo LobeHub knows,
 * so it shows a neutral agent mark, shaped like the `@lobehub/icons` brands it sits beside.
 */
interface ExternalAgentAvatarProps {
  shape?: 'circle' | 'square';
  size?: number;
  style?: CSSProperties;
}

const ExternalAgentAvatar = ({ shape = 'circle', size = 40, style }: ExternalAgentAvatarProps) => (
  <span
    aria-label={'External Agent'}
    role={'img'}
    style={{
      alignItems: 'center',
      background: 'var(--lobe-color-fill-secondary, rgba(0, 0, 0, 0.06))',
      borderRadius: shape === 'circle' ? '50%' : '20%',
      display: 'inline-flex',
      flex: 'none',
      height: size,
      justifyContent: 'center',
      width: size,
      ...style,
    }}
  >
    <BotIcon size={Math.round(size * 0.6)} strokeWidth={1.75} />
  </span>
);

const ExternalAgentIconBase: IconType = memo(
  ({ 'aria-label': ariaLabel = 'External Agent', size = '1em', ...rest }) => (
    <BotIcon {...(rest as object)} aria-label={ariaLabel} size={size} />
  ),
);

export const ExternalAgentIcon = ExternalAgentIconBase as typeof ExternalAgentIconBase & {
  Avatar: typeof ExternalAgentAvatar;
  colorPrimary: string;
  title: string;
};

ExternalAgentIcon.Avatar = ExternalAgentAvatar;
ExternalAgentIcon.colorPrimary = '#6b7280';
ExternalAgentIcon.title = 'External Agent';
