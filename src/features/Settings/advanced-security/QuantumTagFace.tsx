// lobe-design-ignore-file LOBE-PURPLE-GRADIENT, LOBE-GRADIENT-TEXT: decorations the user picks for one small tag
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AtomIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { QuantumTagStyle } from './quantumTagStyles';

const frame = stylex.create({
  box: {
    display: 'inline-flex',
    flex: 'none',
    gap: '4px',
    alignItems: 'center',
    boxSizing: 'border-box',
    height: '22px',
    paddingInline: '8px',
    borderColor: 'transparent',
    borderRadius: '4px',
    borderStyle: 'solid',
    borderWidth: '1px',
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: '20px',
    whiteSpace: 'nowrap',
  },
  icon: { display: 'inline-flex', alignItems: 'center' },
});

// The colors with a number, and those of text and ground, change with the theme. The plain ones
// (such as `gold`) hardly do, for the styles that look the same in both.
const box = stylex.create({
  'aurora': {
    backgroundImage: `linear-gradient(100deg, ${cssVar.cyan10}, ${cssVar.geekblue10} 40%, ${cssVar.purple10} 70%, ${cssVar.magenta10})`,
    backgroundOrigin: 'border-box',
    // Covers all but the border.
    boxShadow: `inset 0 0 0 10px ${cssVar.colorBgContainer}`,
  },
  'badge': {
    gap: '6px',
    overflow: 'hidden',
    paddingInlineStart: 0,
    borderColor: `color-mix(in srgb, ${cssVar.geekblue} 80%, black)`,
    color: cssVar.geekblue10,
    backgroundColor: `color-mix(in srgb, ${cssVar.geekblue} 10%, transparent)`,
  },
  'black-gold': {
    color: `color-mix(in srgb, color-mix(in srgb, ${cssVar.gold} 70%, gray) 65%, white)`,
    backgroundImage: `linear-gradient(100deg, color-mix(in srgb, ${cssVar.gold} 50%, black), color-mix(in srgb, ${cssVar.gold} 50%, white) 45%, color-mix(in srgb, ${cssVar.gold} 60%, black))`,
    backgroundOrigin: 'border-box',
    boxShadow: `inset 0 0 0 10px color-mix(in srgb, ${cssVar.gold} 7%, black)`,
  },
  'contrast': { color: cssVar.colorBgContainer, backgroundColor: cssVar.colorText },
  'glass': {
    borderColor: `color-mix(in srgb, ${cssVar.geekblue} 28%, transparent)`,
    color: cssVar.geekblue10,
    backgroundImage: `linear-gradient(180deg, color-mix(in srgb, ${cssVar.geekblue} 8%, transparent), color-mix(in srgb, ${cssVar.geekblue} 20%, transparent))`,
    boxShadow: `inset 0 1px 0 color-mix(in srgb, white 35%, transparent), 0 1px 3px color-mix(in srgb, ${cssVar.geekblue} 15%, transparent)`,
  },
  'gradient-text': { paddingInline: 0, fontWeight: 600 },
  'holographic': {
    borderColor: 'color-mix(in srgb, white 45%, transparent)',
    color: `color-mix(in srgb, ${cssVar.geekblue} 25%, black)`,
    backgroundImage: `linear-gradient(110deg, color-mix(in srgb, ${cssVar.cyan} 38%, white), color-mix(in srgb, ${cssVar.geekblue} 32%, white) 28%, color-mix(in srgb, ${cssVar.purple} 36%, white) 52%, color-mix(in srgb, ${cssVar.magenta} 34%, white) 74%, color-mix(in srgb, ${cssVar.gold} 45%, white))`,
    backgroundOrigin: 'border-box',
  },
  'indigo': {
    color: 'white',
    backgroundImage: `linear-gradient(100deg, color-mix(in srgb, ${cssVar.geekblue} 80%, black), color-mix(in srgb, ${cssVar.purple} 70%, black))`,
    backgroundOrigin: 'border-box',
  },
  'lattice': {
    borderColor: `color-mix(in srgb, ${cssVar.geekblue} 40%, transparent)`,
    fontWeight: 600,
    color: cssVar.geekblue10,
    backgroundColor: `color-mix(in srgb, ${cssVar.geekblue} 10%, transparent)`,
    backgroundImage: `radial-gradient(color-mix(in srgb, ${cssVar.geekblue} 40%, transparent) 0.8px, transparent 1px)`,
    backgroundSize: '6px 6px',
  },
  'plain': {
    borderColor: `color-mix(in srgb, ${cssVar.purple} 35%, transparent)`,
    color: cssVar.purple10,
    backgroundColor: `color-mix(in srgb, ${cssVar.purple} 10%, transparent)`,
  },
  'seal': {
    gap: '6px',
    paddingInline: 0,
    fontWeight: 400,
    color: cssVar.colorText,
  },
  'titanium': {
    borderColor: `color-mix(in srgb, ${cssVar.colorText} 32%, ${cssVar.colorBgContainer})`,
    color: cssVar.colorText,
    backgroundImage: `linear-gradient(105deg, color-mix(in srgb, ${cssVar.colorText} 13%, ${cssVar.colorBgContainer}), color-mix(in srgb, ${cssVar.colorText} 3%, ${cssVar.colorBgContainer}) 30%, color-mix(in srgb, ${cssVar.colorText} 20%, ${cssVar.colorBgContainer}) 55%, color-mix(in srgb, ${cssVar.colorText} 6%, ${cssVar.colorBgContainer}) 78%, color-mix(in srgb, ${cssVar.colorText} 18%, ${cssVar.colorBgContainer}))`,
  },
});

const icon = stylex.create({
  'aurora': { color: cssVar.geekblue10 },
  'badge': {
    height: '20px',
    paddingInline: '6px',
    color: 'white',
    backgroundColor: `color-mix(in srgb, ${cssVar.geekblue} 80%, black)`,
  },
  'gradient-text': { color: cssVar.cyan10 },
  'seal': {
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    borderRadius: '50%',
    color: 'white',
    backgroundImage: `linear-gradient(135deg, color-mix(in srgb, ${cssVar.cyan} 70%, black), color-mix(in srgb, ${cssVar.geekblue} 85%, black) 50%, ${cssVar.purple})`,
  },
});

const gradientText = stylex.create({
  text: {
    color: 'transparent',
    backgroundClip: 'text',
    backgroundImage: `linear-gradient(100deg, ${cssVar.cyan10}, ${cssVar.geekblue10} 40%, ${cssVar.purple10} 70%, ${cssVar.magenta10})`,
  },
});

/** The tag in one of its styles, without what a click on it does. */
const QuantumTagFace = ({ variant }: { variant: QuantumTagStyle }) => {
  const { t } = useTranslation('setting');
  return (
    <span {...stylex.props(frame.box, box[variant])}>
      <span
        aria-hidden
        {...stylex.props(frame.icon, variant in icon && icon[variant as keyof typeof icon])}
      >
        <AtomIcon size="1em" />
      </span>
      <span
        {...stylex.props(
          (variant === 'aurora' || variant === 'gradient-text') && gradientText.text,
        )}
      >
        {t('deviceSecurity.quantumResistant.title')}
      </span>
    </span>
  );
};

export default QuantumTagFace;
