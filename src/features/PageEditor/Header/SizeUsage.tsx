'use client';

import { Flexbox, Popover, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useDocumentSizeNotice } from '@/features/EditorCanvas/useDocumentSizeNotice';

const styles = stylex.create({
  pill: {
    appearance: 'none',
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadiusSM,
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 14,
    lineHeight: '22px',
    marginInlineStart: 4,
    paddingBlock: 0,
    paddingInline: 6,
    whiteSpace: 'nowrap',
  },
  warn: {
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillSecondary },
    color: cssVar.colorTextSecondary,
  },
  grace: { backgroundColor: cssVar.colorWarningBg, color: cssVar.colorWarningText },
  blocked: { backgroundColor: cssVar.colorErrorBg, color: cssVar.colorErrorText },
  content: { paddingBlock: 4, paddingInline: 4 },
});

/**
 * The page's share of its plan's per-page size limit, shown in the header
 * from 80%: neutral while under the limit, then in the warning and error
 * colors. Opening it shows the size, the limit, the plan and how to raise it.
 */
const SizeUsage = memo<{ documentId: string }>(({ documentId }) => {
  const { t } = useTranslation('file');
  const size = useDocumentSizeNotice(documentId);
  if (!size) return null;

  const { action, notice, planLabel, values } = size;
  const usage = t('pageEditor.sizeLimit.usage', { percent: values.percent });
  const detail = `${values.size} / ${values.limit}`;

  return (
    <Popover
      placement={'bottomLeft'}
      trigger={'click'}
      content={
        <Flexbox gap={12} {...stylex.props(styles.content)}>
          <Flexbox gap={4}>
            <Text type={'secondary'}>{t('pageEditor.sizeLimit.popover.title')}</Text>
            <Flexbox horizontal align={'center'} gap={6}>
              <Text>{detail}</Text>
              {planLabel && (
                <Text>
                  {'· '}
                  {t('pageEditor.sizeLimit.popover.plan', { plan: planLabel })}
                </Text>
              )}
            </Flexbox>
          </Flexbox>
          {action && <div>{action}</div>}
        </Flexbox>
      }
    >
      <button
        aria-label={usage}
        data-size-state={notice.kind}
        type={'button'}
        {...stylex.props(styles.pill, styles[notice.kind])}
      >
        {usage}
      </button>
    </Popover>
  );
});

SizeUsage.displayName = 'SizeUsage';

export default SizeUsage;
