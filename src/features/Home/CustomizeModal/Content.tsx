'use client';

import { ActionIcon, Button, Flexbox, Switch, Text, useModalContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { RotateCcw, XIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import CountStepper from './components/CountStepper';
import PresetBar from './components/PresetBar';
import SettingRow from './components/SettingRow';
import { HOME_COUNT_MAX, HOME_COUNT_MIN, HOME_WIDGET_GROUPS } from './config';
import { useHomeCustomization } from './useHomeCustomization';

const styles = stylex.create({
  body: {
    overflowY: 'auto',
    maxBlockSize: 'min(70vh, 560px)',
    paddingBlockStart: densityTokens['--lobe-density-content-gap'],
    paddingBlockEnd: densityTokens['--lobe-density-modal-padding'],
    paddingInline: densityTokens['--lobe-density-modal-padding'],
  },
  footer: {
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInlineStart: densityTokens['--lobe-density-content-gap'],
    paddingInlineEnd: densityTokens['--lobe-density-modal-padding'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  header: {
    paddingBlockStart: densityTokens['--lobe-density-card-padding'],
    paddingBlockEnd: '4px',
    paddingInline: densityTokens['--lobe-density-modal-padding'],
  },
});

const CustomizeModalContent = memo(() => {
  const { t } = useTranslation('home');
  const { close } = useModalContext();
  const { modalPadding, pageTitleFontSize, sectionGap } = useDensityTokens();
  const {
    applyPreset,
    isWidgetHidden,
    preset,
    recentsCount,
    reset,
    setRecentsCount,
    showPortrait,
    togglePortrait,
    toggleWidget,
    usageActive,
  } = useHomeCustomization();

  return (
    <Flexbox>
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.header).className}
        gap={sectionGap}
        justify={'space-between'}
      >
        <Text as={'h2'} fontSize={pageTitleFontSize} weight={600}>
          {t('dashboard.customize.title')}
        </Text>
        <ActionIcon
          icon={XIcon}
          size={'small'}
          title={t('close', { ns: 'common' })}
          onClick={close}
        />
      </Flexbox>

      <Flexbox className={stylex.props(styles.body).className} gap={modalPadding}>
        <SettingRow title={t('dashboard.customize.preset.label')}>
          <PresetBar value={preset} onChange={applyPreset} />
        </SettingRow>

        {/* No heading: the groups below name parts of the page, and a heading
            over this single row would promise a category that has one member
            and no page to point at. Its own label and description say enough. */}
        <SettingRow
          description={t('dashboard.customize.portrait.desc')}
          title={t('dashboard.customize.portrait.title')}
        >
          <Switch
            aria-label={t('dashboard.customize.portrait.title')}
            checked={showPortrait}
            size={'small'}
            onChange={togglePortrait}
          />
        </SettingRow>

        {HOME_WIDGET_GROUPS.map((group) => (
          <Flexbox gap={12} key={group.key}>
            <Text fontSize={12} type={'secondary'} weight={600}>
              {t(`dashboard.customize.group.${group.key}`)}
            </Text>
            {/* The usage widget is a business slot: a deployment without it
                must not show a switch that toggles nothing. */}
            {group.widgets
              .filter((key) => key !== 'usage' || usageActive)
              .map((key) => (
                <SettingRow key={key} title={t(`dashboard.customize.widget.${key}`)}>
                  <Switch
                    aria-label={t(`dashboard.customize.widget.${key}`)}
                    checked={!isWidgetHidden(key)}
                    size={'small'}
                    onChange={() => toggleWidget(key)}
                  />
                </SettingRow>
              ))}
          </Flexbox>
        ))}

        <Flexbox gap={12}>
          <Text fontSize={12} type={'secondary'} weight={600}>
            {t('dashboard.customize.group.listSize')}
          </Text>
          {/* A section that isn't on the page has no length to tune. */}
          <SettingRow title={t('dashboard.customize.recents.count.title')}>
            <CountStepper
              disabled={isWidgetHidden('recents')}
              label={t('dashboard.customize.recents.count.title')}
              max={HOME_COUNT_MAX}
              min={HOME_COUNT_MIN}
              value={recentsCount}
              onChange={setRecentsCount}
            />
          </SettingRow>
        </Flexbox>
      </Flexbox>

      <Flexbox horizontal align={'center'} className={stylex.props(styles.footer).className}>
        <Button
          htmlType={'button'}
          icon={<RotateCcw size="1em" />}
          size={'small'}
          variant={'ghost'}
          onClick={reset}
        >
          {t('dashboard.customize.reset')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

export default CustomizeModalContent;
