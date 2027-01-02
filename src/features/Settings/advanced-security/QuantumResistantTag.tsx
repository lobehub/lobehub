import { Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AtomIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

// Dark in both themes, so the glow and the light text look and read the same in each.
const styles = stylex.create({
  rim: {
    display: 'inline-flex',
    flex: 'none',
    padding: '1px',
    borderRadius: '6px',
    backgroundImage: `linear-gradient(100deg, ${cssVar.cyan}, ${cssVar.geekblue} 35%, ${cssVar.magenta} 75%, ${cssVar.gold})`,
    boxShadow: `-3px 0 10px -2px color-mix(in srgb, ${cssVar.cyan} 55%, transparent), 3px 0 10px -2px color-mix(in srgb, ${cssVar.magenta} 55%, transparent)`,
  },
  face: {
    display: 'inline-flex',
    gap: '4px',
    alignItems: 'center',
    height: '20px',
    paddingInline: '8px',
    borderRadius: '5px',
    fontSize: '12px',
    fontWeight: 500,
    color: 'white',
    whiteSpace: 'nowrap',
    backgroundColor: `color-mix(in srgb, ${cssVar.geekblue} 30%, black)`,
    // A gloss along the top, and a glow in two corners.
    backgroundImage: `linear-gradient(180deg, color-mix(in srgb, white 22%, transparent), transparent 45%), radial-gradient(ellipse 45% 130% at 0% 100%, color-mix(in srgb, ${cssVar.cyan} 60%, transparent), transparent), radial-gradient(ellipse 55% 130% at 100% 0%, color-mix(in srgb, ${cssVar.magenta} 55%, transparent), transparent)`,
  },
  atom: {
    display: 'inline-flex',
    color: `color-mix(in srgb, ${cssVar.cyan} 45%, white)`,
    filter: `drop-shadow(0 0 3px ${cssVar.cyan})`,
  },
});

/** For a key that signs with ML-DSA. It says nothing about encryption: these keys only sign. */
const QuantumResistantTag = () => {
  const { t } = useTranslation('setting');
  return (
    <Tooltip title={t('deviceSecurity.quantumResistant.desc')}>
      <span {...stylex.props(styles.rim)}>
        <span {...stylex.props(styles.face)}>
          <span aria-hidden {...stylex.props(styles.atom)}>
            <AtomIcon size="1em" />
          </span>
          {t('deviceSecurity.quantumResistant.title')}
        </span>
      </span>
    </Tooltip>
  );
};

export default QuantumResistantTag;
