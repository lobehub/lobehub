'use client';

import { Block, Empty, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MessagesSquare } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import urlJoin from 'url-join';

import AsyncBoundary from '@/components/AsyncBoundary';
import Loading from '@/components/Loading/BrandTextLoading';
import AgentBreadcrumb from '@/features/AgentBreadcrumb';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useAgentStore } from '@/store/agent';
import { densityTokens } from '@/styles/density.stylex';

import { lessonSectionLabel } from '../helpers';
import { useExpertiseDomain, useExpertiseLesson } from '../hooks';

const styles = stylex.create({
  body: {
    overflowY: 'auto',
    display: 'flex',
  },
  sections: {
    overflow: 'hidden',
    width: 'min(100%, 760px)',
  },
  sectionItem: {
    display: 'grid',
    gridTemplateColumns: '72px minmax(0, 1fr)',
    gap: densityTokens['--lobe-density-section-gap'],

    paddingBlock: '14px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  // Every section after the first is divided from the one above it.
  sectionItemDivided: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  title: {
    maxWidth: '880px',
    textWrap: 'balance',
  },
  hitTitle: {
    minWidth: 0,
  },
});

/** Labels a lesson section, falling back to the raw key when no polarity declares it. */
const SectionLabel = memo<{ sectionKey: string }>(({ sectionKey }) => {
  const { t } = useTranslation('selfLearning');
  const label = lessonSectionLabel(sectionKey);
  return <>{label ? t(label) : sectionKey}</>;
});

SectionLabel.displayName = 'ExpertiseSectionLabel';

const LessonDetail = memo(() => {
  const { t } = useTranslation('selfLearning');
  const { domainId, lessonId } = useParams();
  const activeAgentId = useAgentStore((s) => s.activeAgentId);
  const {
    data: domain,
    error: domainError,
    revalidate: revalidateDomain,
  } = useExpertiseDomain(domainId);
  const { data, error, isLoading, notFound, revalidate } = useExpertiseLesson(lessonId);
  const domainPath =
    activeAgentId && domainId
      ? urlJoin('/agent', activeAgentId, 'self-evolving', domainId)
      : undefined;
  const experiencePath = domainPath ? urlJoin(domainPath, 'experience') : undefined;
  const sections = data?.lesson.sections.filter(
    (section) =>
      section.key !== 'rule' ||
      section.body.trim().toLocaleLowerCase() !== data.lesson.title.trim().toLocaleLowerCase(),
  );

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        styles={{ left: { paddingInlineStart: 24 } }}
        left={
          activeAgentId ? (
            <AgentBreadcrumb
              agentId={activeAgentId}
              title={t('title')}
              extraItems={[
                <Link key={'domain'} to={domainPath ?? '#'}>
                  {domain?.domain.title ?? '…'}
                </Link>,
                <Link key={'experience'} to={experiencePath ?? '#'}>
                  {t('experience.title')}
                </Link>,
                data?.lesson.code ?? '…',
              ]}
            />
          ) : null
        }
      />
      <Flexbox className={stylex.props(styles.body).className} flex={1} width={'100%'}>
        <WideScreenContainer>
          <AsyncBoundary
            data={data}
            empty={<Empty title={t('rules.detail.notFound')} />}
            error={error}
            errorVariant={'page'}
            isEmpty={notFound && !data}
            isLoading={isLoading}
            loading={<Loading debugId={'SelfLearningLesson'} />}
            onRetry={() => void revalidate()}
          >
            {data && (
              <Flexbox gap={20} paddingBlock={'14px 64px'}>
                <Flexbox gap={10}>
                  <Text fontSize={12} type={'secondary'} weight={600}>
                    {t('rules.detail.eyebrow', { code: data.lesson.code })}
                  </Text>
                  <Text
                    className={stylex.props(styles.title).className}
                    fontSize={26}
                    lineHeight={1.35}
                    weight={700}
                  >
                    {data.lesson.title}
                  </Text>
                  <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
                    <Text fontSize={12.5} type={'secondary'}>
                      {t('rules.detail.meta', {
                        hits: data.lesson.hitCount,
                        runs: data.lesson.hitRunCount,
                      })}
                    </Text>
                    {data.lesson.layer && <Tag>{data.lesson.layer}</Tag>}
                  </Flexbox>
                  {!!domainError && (
                    <Text fontSize={12.5} type={'danger'}>
                      {t('rules.detail.domainUnavailable')} ·{' '}
                      <Text as={'button'} type={'info'} onClick={() => void revalidateDomain()}>
                        {t('rules.detail.retry')}
                      </Text>
                    </Text>
                  )}
                </Flexbox>

                <Block
                  className={stylex.props(styles.sections).className}
                  padding={0}
                  variant={'outlined'}
                >
                  {sections?.map((section, index) => (
                    <div
                      key={section.key}
                      {...stylex.props(styles.sectionItem, index > 0 && styles.sectionItemDivided)}
                    >
                      <Text fontSize={12} type={'secondary'} weight={600}>
                        <SectionLabel sectionKey={section.key} />
                      </Text>
                      <Text fontSize={14} lineHeight={1.65}>
                        {section.body}
                      </Text>
                    </div>
                  ))}
                </Block>

                <Flexbox gap={10}>
                  <Text fontSize={15} weight={600}>
                    {t('rules.detail.examples')}
                  </Text>
                  {data.hits.length === 0 ? (
                    <Empty
                      description={t('rules.detail.noExamplesDesc')}
                      title={t('rules.detail.noExamples')}
                    />
                  ) : (
                    data.hits.map((hit, index) => (
                      <Block
                        gap={6}
                        key={`${hit.createdAt}-${index}`}
                        padding={14}
                        variant={'outlined'}
                      >
                        <Flexbox horizontal align={'flex-start'} gap={12} justify={'space-between'}>
                          <Text
                            className={stylex.props(styles.hitTitle).className}
                            fontSize={13}
                            lineHeight={1.65}
                          >
                            {hit.example}
                          </Text>
                          <Tag color={hit.outcome === 'pass' ? 'green' : 'red'}>
                            {t(`rules.detail.outcome.${hit.outcome}`)}
                          </Tag>
                        </Flexbox>
                        {hit.note && (
                          <Text fontSize={12} type={'secondary'}>
                            {hit.note}
                          </Text>
                        )}
                        {hit.subjectType === 'topic' && activeAgentId ? (
                          <Link to={urlJoin('/agent', activeAgentId, hit.subjectId)}>
                            <Flexbox horizontal align={'center'} gap={5} style={{ fontSize: 12 }}>
                              <Icon color={cssVar.colorTextSecondary} icon={MessagesSquare} />
                              <Text fontSize={12} type={'secondary'}>
                                {hit.runTitle ?? `#${hit.runIndex}`}
                              </Text>
                            </Flexbox>
                          </Link>
                        ) : (
                          <Text fontSize={11} type={'secondary'}>
                            {hit.runTitle ?? `#${hit.runIndex}`}
                          </Text>
                        )}
                      </Block>
                    ))
                  )}
                </Flexbox>
              </Flexbox>
            )}
          </AsyncBoundary>
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
});

LessonDetail.displayName = 'LessonDetail';

export default LessonDetail;
