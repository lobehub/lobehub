'use client';

import { createStaticStyles, cssVar, cx, Icon } from '@lobehub/ui';
import { Brain, ChartBar, Loader2, MessageSquare } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

const styles = createStaticStyles(({ css }) => ({
  center: css`
    position: absolute;
    inset: 0;

    display: flex;
    align-items: center;
    justify-content: center;

    width: 40px;
    height: 40px;
    margin: auto;
    border-radius: 999px;

    color: ${cssVar.colorTextSecondary};

    background: ${cssVar.colorFillTertiary};
  `,
  container: css`
    position: relative;

    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;

    height: 320px;
  `,
  hint: css`
    margin-block-start: 24px;
    font-size: ${cssVar.fontSize};
    color: ${cssVar.colorTextQuaternary};
  `,
  icon: css`
    position: absolute;
    transform: translate(-50%, -50%);

    display: flex;
    align-items: center;
    justify-content: center;

    width: 30px;
    height: 30px;
    border-radius: ${cssVar.borderRadius};
  `,
  icon1: css`
    inset-block-start: 15px;
    inset-inline-start: 100px;
    color: ${cssVar.geekblue};
    background: ${cssVar.geekblue1};
  `,
  icon2: css`
    inset-block-start: 143px;
    inset-inline-start: 174px;
    color: ${cssVar.colorSuccess};
    background: ${cssVar.colorSuccessBg};
  `,
  icon3: css`
    inset-block-start: 143px;
    inset-inline-start: 26px;
    color: ${cssVar.purple};
    background: ${cssVar.purple1};
  `,
  orbit: css`
    position: absolute;
    inset: 0;

    margin: auto;
    border: 1px dashed ${cssVar.colorBorderSecondary};
    border-radius: 999px;
  `,
  orbit1: css`
    width: 200px;
    height: 200px;
  `,
  orbit2: css`
    width: 140px;
    height: 140px;
  `,
  orbit3: css`
    width: 80px;
    height: 80px;
  `,
  orbitGroup: css`
    position: relative;
    width: 200px;
    height: 200px;

    @keyframes orbit-spin {
      from {
        transform: rotate(0deg);
      }

      to {
        transform: rotate(360deg);
      }
    }

    animation: orbit-spin 20s linear infinite;

    @media (prefers-reduced-motion: reduce) {
      animation: none;
    }
  `,
  spinner: css`
    @keyframes spin {
      from {
        transform: rotate(0deg);
      }

      to {
        transform: rotate(360deg);
      }
    }

    animation: spin 1.5s linear infinite;

    @media (prefers-reduced-motion: reduce) {
      animation: none;
    }
  `,
}));

const RunningState = memo(() => {
  const { t } = useTranslation('eval');

  return (
    <div className={styles.container}>
      <div className={styles.orbitGroup}>
        <div className={cx(styles.orbit, styles.orbit1)} />
        <div className={cx(styles.orbit, styles.orbit2)} />
        <div className={cx(styles.orbit, styles.orbit3)} />
        <div className={cx(styles.icon, styles.icon1)}>
          <Icon icon={Brain} size={ICON_SIZE.md} />
        </div>
        <div className={cx(styles.icon, styles.icon2)}>
          <Icon icon={MessageSquare} size={ICON_SIZE.md} />
        </div>
        <div className={cx(styles.icon, styles.icon3)}>
          <Icon icon={ChartBar} size={ICON_SIZE.md} />
        </div>
        <div className={styles.center}>
          <Icon className={styles.spinner} icon={Loader2} size={ICON_SIZE.lg} />
        </div>
      </div>
      <div className={styles.hint}>{t('run.running.hint')}</div>
    </div>
  );
});

export default RunningState;
