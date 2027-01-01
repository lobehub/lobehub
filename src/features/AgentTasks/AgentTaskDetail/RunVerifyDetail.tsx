'use client';

import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Check, ChevronDown, ChevronRight, CircleDashed, X } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useVerifyResults } from '@/features/Acceptance';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

const styles = stylex.create({
  check: {
    paddingBlock: '6px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
  },
  // Every check after the first: the rows are always contiguous siblings.
  checkDivided: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  header: {
    justifyContent: 'flex-start',
    width: '100%',
    height: 'auto',
    margin: '-4px',
    padding: '4px',
    borderRadius: cssVar.borderRadius,
    textAlign: 'start',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  list: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
  },
  reason: {
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
});

const verdictIcon = (verdict: string | null) => {
  if (verdict === 'passed') return { color: cssVar.colorSuccess, icon: Check };
  if (verdict) return { color: cssVar.colorError, icon: X };
  return { color: cssVar.colorTextQuaternary, icon: CircleDashed };
};

/**
 * The per-check breakdown behind a run's verdict, fetched only once the run is
 * expanded — a collapsed feed of many rounds should not pull every round's
 * results just to show a tag.
 */
const RunVerifyDetail = memo<{
  /** The run's verdict tag, which follows the list once it is open. */
  extra?: ReactNode;
  operationId?: string | null;
}>(({ extra, operationId }) => {
  const { t } = useTranslation('chat');
  const { data: results } = useVerifyResults(operationId ?? null);
  const [expanded, setExpanded] = useState(true);

  if (!results?.length) return null;

  return (
    <Flexbox gap={6}>
      <Button
        aria-expanded={expanded}
        className={stylex.props(styles.header).className}
        title={t(expanded ? 'taskDetail.runCollapse' : 'taskDetail.runExpand')}
        variant={'ghost'}
        onClick={() => setExpanded((open) => !open)}
      >
        <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 12 }}>
          <Icon color={cssVar.colorTextQuaternary} icon={expanded ? ChevronDown : ChevronRight} />
          <Text fontSize={12} type={'secondary'}>
            {t('taskDetail.runVerify.checklist')}
          </Text>
          {extra}
        </Flexbox>
      </Button>
      {expanded && (
        <Flexbox className={stylex.props(styles.list).className}>
          {results.map((result, index) => {
            const meta = verdictIcon(result.verdict);
            // An LLM judge's reasoning IS its product; a programmatic check
            // usually has none, and then the verdict alone is the whole story.
            const reasoning = (result.toulmin as { reasoning?: string } | null)?.reasoning;

            return (
              <Flexbox
                className={stylex.props(styles.check, index > 0 && styles.checkDivided).className}
                gap={4}
                key={result.id}
              >
                <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 13 }}>
                  <Icon color={meta.color} icon={meta.icon} style={{ flex: 'none' }} />
                  <Text ellipsis fontSize={13} style={{ flex: 1, minWidth: 0 }}>
                    {result.checkItemTitle}
                  </Text>
                </Flexbox>
                {reasoning && (
                  <Text {...sx(styles.reason, { whiteSpace: 'pre-wrap' })}>{reasoning}</Text>
                )}
              </Flexbox>
            );
          })}
        </Flexbox>
      )}
    </Flexbox>
  );
});

RunVerifyDetail.displayName = 'RunVerifyDetail';

export default RunVerifyDetail;
