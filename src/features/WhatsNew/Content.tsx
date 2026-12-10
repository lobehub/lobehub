'use client';

import { Button, Flexbox, Switch, Text, useModalContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

import MotionHero from './MotionHero';
import type { WhatsNewItem, WhatsNewToggle } from './types';

const styles = stylex.create({
<<<<<<< HEAD
  action: {
    marginBlockStart: densityTokens['--lobe-density-space-xl'],
    marginInline: densityTokens['--lobe-density-space2xl'],
    paddingBlockStart: densityTokens['--lobe-density-space-xl'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
=======
>>>>>>> origin/main
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-space2xs'],
    paddingBlockStart: densityTokens['--lobe-density-space-xl'],
    paddingInline: densityTokens['--lobe-density-space2xl'],
  },
  description: {
    margin: 0,
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: densityTokens['--lobe-density-line-height'],
    color: cssVar.colorTextSecondary,
  },
  dot: {
<<<<<<< HEAD
    cursor: 'pointer',
    appearance: 'none',
    inlineSize: '6px',
    blockSize: '6px',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'transparent',
=======
    inlineSize: '6px',
    blockSize: '6px',
>>>>>>> origin/main
    borderRadius: '3px',
    backgroundColor: cssVar.colorFillSecondary,
    transitionProperty: 'inline-size',
    transitionDuration: '0.2s',
  },
  dotActive: {
    inlineSize: '16px',
    backgroundColor: cssVar.colorPrimary,
  },
  footer: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: densityTokens['--lobe-density-space-xl'],
    paddingInline: densityTokens['--lobe-density-space2xl'],
  },
  hero: {
    overflow: 'hidden',
    blockSize: '200px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  setting: {
    cursor: 'pointer',
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
    marginBlockStart: densityTokens['--lobe-density-space-xl'],
    marginInline: densityTokens['--lobe-density-space2xl'],
    paddingBlockStart: densityTokens['--lobe-density-space-xl'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  settingText: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: '2px',
    minInlineSize: 0,
  },
  title: {
    margin: 0,
    fontSize: densityTokens['--lobe-density-title-font-size'],
    fontWeight: 600,
    lineHeight: 1.4,
  },
});

interface StepLayoutProps {
  eyebrow: string;
  follow?: boolean;
  item: WhatsNewItem;
  toggle?: WhatsNewToggle;
}

const StepLayout = memo<StepLayoutProps>(({ eyebrow, follow, item, toggle }) => {
  const copy = item.useCopy();
<<<<<<< HEAD
  const { Action, Hero, Motion } = item;
=======
>>>>>>> origin/main

  return (
    <>
      <div {...stylex.props(styles.hero)}>
<<<<<<< HEAD
        {Hero ? <Hero /> : Motion ? <MotionHero Motion={Motion} follow={follow} /> : null}
=======
        <MotionHero Motion={item.Motion} follow={follow} />
>>>>>>> origin/main
      </div>
      <div {...stylex.props(styles.body)}>
        <Text fontSize={12} type={'secondary'}>
          {eyebrow}
        </Text>
        <h2 {...stylex.props(styles.title)}>{copy.title}</h2>
        <p {...stylex.props(styles.description)}>{copy.description}</p>
      </div>
<<<<<<< HEAD
      {Action && (
        <div {...stylex.props(styles.action)}>
          <Action />
        </div>
      )}
=======
>>>>>>> origin/main
      {toggle && (
        <label {...stylex.props(styles.setting)}>
          <div {...stylex.props(styles.settingText)}>
            <Text weight={500}>{copy.settingLabel}</Text>
            {copy.settingHint && (
              <Text fontSize={12} type={'secondary'}>
                {copy.settingHint}
              </Text>
            )}
          </div>
          <Switch checked={toggle.checked} onChange={toggle.onChange} />
        </label>
      )}
    </>
  );
});

StepLayout.displayName = 'WhatsNewStepLayout';

const ToggleStep = memo<{ eyebrow: string; item: WhatsNewItem; useToggle: () => WhatsNewToggle }>(
  ({ eyebrow, item, useToggle }) => {
    const toggle = useToggle();
    const [touched, setTouched] = useState(false);

    return (
      <StepLayout
        eyebrow={eyebrow}
        follow={touched ? toggle.checked : undefined}
        item={item}
        toggle={{
          checked: toggle.checked,
          onChange: (checked) => {
            setTouched(true);
            toggle.onChange(checked);
          },
        }}
      />
    );
  },
);

ToggleStep.displayName = 'WhatsNewToggleStep';

const WhatsNewContent = memo<{ items: WhatsNewItem[] }>(({ items }) => {
  const { t } = useTranslation('changelog');
  const { close } = useModalContext();
  const [index, setIndex] = useState(0);

  const item = items[index];
  const multiple = items.length > 1;
  const last = index === items.length - 1;
  const eyebrow = multiple
    ? t('whatsNew.eyebrowStep', { current: index + 1, total: items.length })
    : t('whatsNew.eyebrow');

  return (
    <Flexbox>
      {item.useToggle ? (
        <ToggleStep eyebrow={eyebrow} item={item} key={item.slug} useToggle={item.useToggle} />
      ) : (
        <StepLayout eyebrow={eyebrow} item={item} key={item.slug} />
      )}
      <div {...stylex.props(styles.footer)}>
        <Flexbox horizontal gap={6}>
          {multiple &&
            items.map(({ slug }, dotIndex) => (
<<<<<<< HEAD
              <button
                {...stylex.props(styles.dot, dotIndex === index && styles.dotActive)}
                key={slug}
                type={'button'}
                aria-label={t('whatsNew.eyebrowStep', {
                  current: dotIndex + 1,
                  total: items.length,
                })}
                onClick={() => setIndex(dotIndex)}
=======
              <span
                {...stylex.props(styles.dot, dotIndex === index && styles.dotActive)}
                key={slug}
>>>>>>> origin/main
              />
            ))}
        </Flexbox>
        <Flexbox horizontal gap={8}>
<<<<<<< HEAD
          {index > 0 ? (
            <Button onClick={() => setIndex(index - 1)}>{t('whatsNew.prev')}</Button>
          ) : (
            !last && <Button onClick={() => close()}>{t('whatsNew.skip')}</Button>
          )}
=======
          {!last && <Button onClick={() => close()}>{t('whatsNew.skip')}</Button>}
>>>>>>> origin/main
          <Button variant={'primary'} onClick={() => (last ? close() : setIndex(index + 1))}>
            {last ? t('whatsNew.done') : t('whatsNew.next')}
          </Button>
        </Flexbox>
      </div>
    </Flexbox>
  );
});

WhatsNewContent.displayName = 'WhatsNewContent';

export default WhatsNewContent;
