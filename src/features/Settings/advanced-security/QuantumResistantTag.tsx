import { Popover, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import QuantumTagFace from './QuantumTagFace';
import { QUANTUM_TAG_STYLES } from './quantumTagStyles';
import { useQuantumTagStyle } from './useQuantumTagStyle';

const styles = stylex.create({
  tag: {
    cursor: 'pointer',
    display: 'inline-flex',
    flex: 'none',
    padding: 0,
    borderStyle: 'none',
    borderRadius: '4px',
    fontFamily: 'inherit',
    backgroundColor: 'transparent',
  },
  // Keeps its place, so that the chosen style does not replace another one in view.
  loading: { visibility: 'hidden' },
  panel: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px' },
  title: { fontSize: '12px', color: cssVar.colorTextSecondary },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(2, auto)', gap: '4px' },
  option: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '36px',
    paddingBlock: '6px',
    paddingInline: '8px',
    borderColor: 'transparent',
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: '1px',
    fontFamily: 'inherit',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
  },
  chosen: { borderColor: cssVar.colorText },
});

/**
 * For a key that signs with ML-DSA. It says nothing about encryption: these keys only sign.
 * A click lets the user choose how it looks.
 */
const QuantumResistantTag = () => {
  const { t } = useTranslation('setting');
  const { choose, loading, style } = useQuantumTagStyle();
  const [open, setOpen] = useState(false);
  const chosen = useRef<HTMLButtonElement>(null);

  return (
    <Popover
      arrow={false}
      open={open}
      placement={'bottomLeft'}
      popupProps={{ initialFocus: chosen }}
      styles={{ content: { padding: 0 } }}
      trigger={'click'}
      content={
        <div {...stylex.props(styles.panel)}>
          <span {...stylex.props(styles.title)}>
            {t('deviceSecurity.quantumResistant.chooseStyle')}
          </span>
          <div {...stylex.props(styles.grid)}>
            {QUANTUM_TAG_STYLES.map((one) => (
              <button
                aria-label={t(`deviceSecurity.quantumResistant.style.${one}`)}
                aria-pressed={one === style}
                key={one}
                ref={one === style ? chosen : undefined}
                type={'button'}
                {...stylex.props(styles.option, one === style && styles.chosen)}
                onClick={() => choose(one)}
              >
                <QuantumTagFace variant={one} />
              </button>
            ))}
          </div>
        </div>
      }
      onOpenChange={setOpen}
    >
      <button type={'button'} {...stylex.props(styles.tag, loading && styles.loading)}>
        <Tooltip title={open ? undefined : t('deviceSecurity.quantumResistant.desc')}>
          <span {...stylex.props(styles.tag)}>
            <QuantumTagFace variant={style} />
          </span>
        </Tooltip>
      </button>
    </Popover>
  );
};

export default QuantumResistantTag;
