'use client';

import {
  EXPERTISE_RULE_DIRECTIONS,
  type ExpertiseEnforcement,
  type ExpertiseRuleDirection,
} from '@lobechat/types';
import {
  ActionIcon,
  Button,
  createModal,
  DropdownMenu,
  Flexbox,
  Icon,
  Spin,
  Text,
  TextArea,
  textStyles,
  toast,
  Tooltip,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowLeftIcon,
  BellIcon,
  ChevronDownIcon,
  ClipboardCheckIcon,
  FolderIcon,
  FolderPlusIcon,
  PencilLineIcon,
  ShieldCheckIcon,
  XIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import GeneratingBorder from '@/components/GeneratingBorder';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { expertiseService, type RuleDraft, type RuleGroup } from '@/services/expertise';
import { shinyTextStyles } from '@/styles';
import { sx } from '@/styles/sx';

import { DIRECTION_ICON } from './DirectionToggle';
import { composeStyles, type CreatedGroup, createGroupModal } from './GroupModal';
import { useScopeLabel } from './labels';

const styles = stylex.create({
  chip: {
    cursor: 'pointer',
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '4px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    fontSize: '12.5px',
    color: cssVar.colorTextSecondary,
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  field: { fontSize: '13px' },
});

/** What the reviewer can claim; `compiled` is only set by the compiler. */
type Compilability = 'compilable' | 'not-compilable';

interface GroupChoice {
  gate: string;
  id: string;
  scopes: RuleGroup['scopes'];
  title: string;
}

interface ComposeContentProps {
  /**
   * Whether a new group may be opened from here. A new group always mounts on the reviewer, so
   * writing into an agent's part must stay within that agent's existing groups.
   */
  canOpenGroup?: boolean;
  defaultGroupId?: string;
  groups: RuleGroup[];
  onCreated: (id: string) => void;
}

/**
 * Writing a rule works like creating a goal: say it in a sentence or paste a document, let the
 * model draft the rule and its fields, then correct anything before it is saved. "Write it
 * myself" skips the draft and lands on the same review form.
 */
const ComposeContent = ({
  canOpenGroup = true,
  defaultGroupId,
  groups: initialGroups,
  onCreated,
}: ComposeContentProps) => {
  const { t } = useTranslation('memory');
  const { close } = useModalContext();
  const scopeLabel = useScopeLabel();
  const [step, setStep] = useState<'describe' | 'preparing' | 'review'>('describe');
  const [brief, setBrief] = useState('');
  const [groups, setGroups] = useState<GroupChoice[]>(() =>
    initialGroups.map((group) => ({
      gate: group.domain.domainFilter,
      id: group.domain.id,
      scopes: group.scopes,
      title: group.domain.title,
    })),
  );
  const [groupId, setGroupId] = useState<string | undefined>(defaultGroupId ?? groups[0]?.id);
  const [newGroup, setNewGroup] = useState<RuleDraft['newGroup']>(null);
  const [title, setTitle] = useState('');
  const [why, setWhy] = useState('');
  const [how, setHow] = useState('');
  const [limits, setLimits] = useState('');
  const [enforcement, setEnforcement] = useState<ExpertiseEnforcement>('remind');
  // Left unset when writing by hand: the page judges it afterwards unless the reviewer picks.
  const [direction, setDirection] = useState<ExpertiseRuleDirection>();
  const [compilability, setCompilability] = useState<Compilability>('not-compilable');
  const [busy, setBusy] = useState(false);
  /** Save failure, shown above the footer buttons: the modal stays open with the user's input. */
  const [error, setError] = useState<InlineErrorState | null>(null);
  const [tick, setTick] = useState(0);

  const group = groups.find((g) => g.id === groupId);
  const generating = [
    t('rules.compose.generating'),
    t('rules.compose.generatingTitle'),
    t('rules.compose.generatingFields'),
    t('rules.compose.generatingGroup'),
  ];

  useEffect(() => {
    if (step !== 'preparing') return;
    const timer = window.setInterval(() => setTick((n) => n + 1), 2400);
    return () => window.clearInterval(timer);
  }, [step]);

  const draft = async () => {
    const text = brief.trim();
    if (!text) return;
    setStep('preparing');
    try {
      const drafted = await expertiseService.draftRule({
        brief: text,
        groups: groups.map(({ gate, id, title: groupTitle }) => ({ gate, id, title: groupTitle })),
      });
      setTitle(drafted.title);
      setWhy(drafted.why ?? '');
      setHow(drafted.how ?? '');
      setLimits(drafted.limits ?? '');
      setEnforcement(drafted.enforcement);
      setDirection(drafted.direction);
      setCompilability(drafted.compilability);
      if (drafted.groupId) {
        setGroupId(drafted.groupId);
        setNewGroup(null);
      } else if (drafted.newGroup && canOpenGroup) {
        setGroupId(undefined);
        setNewGroup(drafted.newGroup);
      }
    } catch (err) {
      console.error('[MemoryRules] rule draft failed:', err);
      setTitle(text.split('\n')[0].slice(0, 120));
      toast.warning(t('rules.compose.generateFailed'));
    }
    setStep('review');
  };

  const addGroup = () =>
    createGroupModal({
      onDone: (created?: CreatedGroup) => {
        if (!created) return;
        setGroups((current) => [...current, { ...created, scopes: [] }]);
        setGroupId(created.id);
        setNewGroup(null);
      },
    });

  const submit = async () => {
    if (!title.trim() || busy) return;
    setError(null);
    if (!groupId && !newGroup) {
      setError(toInlineError(t('rules.compose.needGroup')));
      return;
    }
    setBusy(true);
    try {
      const domainId =
        groupId ??
        (await expertiseService.createRuleGroup({ gate: newGroup!.gate, title: newGroup!.title }));
      if (!domainId) return;
      const created = await expertiseService.createRule({
        compilability,
        direction,
        domainId,
        enforcement,
        how: how.trim() || undefined,
        limits: limits.trim() || undefined,
        title: title.trim(),
        why: why.trim() || undefined,
      });
      if (created) onCreated(created.id);
      close();
    } catch (err) {
      console.error('[MemoryRules] rule save failed:', err);
      setError(toInlineError(t('rules.saveFailedRetry'), err));
    } finally {
      setBusy(false);
    }
  };

  const groupLabel = group
    ? group.title
    : newGroup
      ? t('rules.compose.newGroupProposed', { title: newGroup.title })
      : t('rules.compose.noGroup');

  return (
    <Flexbox
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void (step === 'describe' ? draft() : submit());
        }
      }}
    >
      <Flexbox className={stylex.props(composeStyles.head).className} gap={6}>
        {step === 'review' && (
          <Flexbox horizontal align={'center'} gap={8}>
            <ActionIcon
              icon={ArrowLeftIcon}
              size={'small'}
              title={t('rules.compose.back')}
              onClick={() => setStep('describe')}
            />
            <Text fontSize={12} type={'secondary'}>
              {t('rules.compose.reviewStep')}
            </Text>
          </Flexbox>
        )}
        {step === 'review' ? (
          <input
            autoFocus
            {...stylex.props(composeStyles.title)}
            placeholder={t('rules.compose.titlePlaceholder')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        ) : (
          <div {...stylex.props(composeStyles.titleStatic)}>{t('rules.compose.describeTitle')}</div>
        )}
        {step !== 'review' && (
          <>
            <GeneratingBorder
              className={stylex.props(composeStyles.inputShell).className}
              generating={step === 'preparing'}
            >
              <textarea
                autoFocus
                disabled={step === 'preparing'}
                placeholder={t('rules.compose.describePlaceholder')}
                {...sx(composeStyles.describe, { minHeight: 190 })}
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
              />
            </GeneratingBorder>
            {step === 'preparing' ? (
              <Flexbox
                horizontal
                align={'center'}
                className={stylex.props(composeStyles.status).className}
                gap={8}
              >
                <Spin size={'small'} variant={'network'} />
                <span {...sx(shinyTextStyles.shinyText, textStyles.shiny)}>
                  {generating[tick % generating.length]}
                </span>
              </Flexbox>
            ) : (
              <Text type={'secondary'}>{t('rules.compose.describeHint')}</Text>
            )}
          </>
        )}
        <ActionIcon
          className={stylex.props(composeStyles.close).className}
          icon={XIcon}
          onClick={() => close()}
        />
      </Flexbox>

      {step === 'review' && (
        <Flexbox className={stylex.props(composeStyles.body).className} gap={14}>
          <Flexbox gap={4}>
            <span {...stylex.props(composeStyles.label)}>{t('rules.compose.why')}</span>
            <TextArea
              autoSize={{ maxRows: 6, minRows: 1 }}
              className={stylex.props(styles.field).className}
              value={why}
              onChange={(e) => setWhy(e.target.value)}
            />
          </Flexbox>
          <Flexbox gap={4}>
            <span {...stylex.props(composeStyles.label)}>{t('rules.compose.how')}</span>
            <TextArea
              autoSize={{ maxRows: 6, minRows: 1 }}
              className={stylex.props(styles.field).className}
              value={how}
              onChange={(e) => setHow(e.target.value)}
            />
          </Flexbox>
          <Flexbox gap={4}>
            <span {...stylex.props(composeStyles.label)}>{t('rules.compose.limits')}</span>
            <TextArea
              autoSize={{ maxRows: 6, minRows: 1 }}
              className={stylex.props(styles.field).className}
              value={limits}
              onChange={(e) => setLimits(e.target.value)}
            />
          </Flexbox>
        </Flexbox>
      )}

      {error && (
        <div style={{ paddingBlock: '0 10px', paddingInline: 20 }}>
          <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>
        </div>
      )}

      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(composeStyles.footer).className}
        gap={8}
        justify={'space-between'}
      >
        <Flexbox horizontal align={'center'} gap={2} wrap={'wrap'}>
          {step === 'review' && (
            <>
              <DropdownMenu
                items={[
                  ...groups.map((g) => ({
                    key: g.id,
                    label: g.title,
                    onClick: () => {
                      setGroupId(g.id);
                      setNewGroup(null);
                    },
                  })),
                  ...(newGroup && canOpenGroup
                    ? [
                        {
                          key: 'proposed',
                          label: t('rules.compose.newGroupProposed', { title: newGroup.title }),
                          onClick: () => setGroupId(undefined),
                        },
                      ]
                    : []),
                  ...(canOpenGroup
                    ? [
                        { type: 'divider' as const },
                        {
                          icon: <Icon icon={FolderPlusIcon} />,
                          key: 'new',
                          label: t('rules.actions.newGroup'),
                          onClick: addGroup,
                        },
                      ]
                    : []),
                ]}
              >
                <span {...stylex.props(styles.chip)}>
                  <Icon icon={newGroup && !group ? FolderPlusIcon : FolderIcon} />
                  {groupLabel}
                  <Icon icon={ChevronDownIcon} />
                </span>
              </DropdownMenu>
              <DropdownMenu
                items={EXPERTISE_RULE_DIRECTIONS.map((value) => ({
                  key: value,
                  label: t(`rules.direction.${value}`),
                  onClick: () => setDirection(value),
                }))}
              >
                <span {...stylex.props(styles.chip)}>
                  <Icon icon={DIRECTION_ICON[direction ?? 'unset']} />
                  {direction ? t(`rules.direction.${direction}`) : t('rules.meta.direction')}
                  <Icon icon={ChevronDownIcon} />
                </span>
              </DropdownMenu>
              <DropdownMenu
                items={[
                  {
                    key: 'remind',
                    label: t('rules.compose.enforcementRemind'),
                    onClick: () => setEnforcement('remind'),
                  },
                  {
                    key: 'block',
                    label: t('rules.compose.enforcementBlock'),
                    onClick: () => setEnforcement('block'),
                  },
                ]}
              >
                <span {...stylex.props(styles.chip)}>
                  <Icon icon={enforcement === 'block' ? ShieldCheckIcon : BellIcon} />
                  {t(
                    enforcement === 'block'
                      ? 'rules.enforcement.block'
                      : 'rules.enforcement.remind',
                  )}
                  <Icon icon={ChevronDownIcon} />
                </span>
              </DropdownMenu>
              <DropdownMenu
                items={(['compilable', 'not-compilable'] as const).map((value) => ({
                  key: value,
                  label: t(`rules.method.${value}`),
                  onClick: () => setCompilability(value),
                }))}
              >
                <span {...stylex.props(styles.chip)}>
                  <Icon icon={ClipboardCheckIcon} />
                  {t(`rules.method.${compilability}`)}
                  <Icon icon={ChevronDownIcon} />
                </span>
              </DropdownMenu>
              {group && group.scopes.length > 0 && (
                <Tooltip title={t('rules.group.gate', { gate: group.gate })}>
                  <span {...sx(styles.chip, { cursor: 'default' })}>
                    {t('rules.compose.scope', { scopes: scopeLabel(group.scopes) })}
                  </span>
                </Tooltip>
              )}
            </>
          )}
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={4}>
          {step === 'describe' && (
            <Button
              icon={<Icon icon={PencilLineIcon} />}
              style={{ color: cssVar.colorTextTertiary }}
              variant={'ghost'}
              onClick={() => setStep('review')}
            >
              {t('rules.compose.blank')}
            </Button>
          )}
          <Button
            disabled={step === 'describe' ? !brief.trim() : !title.trim()}
            loading={busy || step === 'preparing'}
            variant={'primary'}
            onClick={() => void (step === 'describe' ? draft() : submit())}
          >
            {step === 'describe' ? t('rules.compose.next') : t('rules.compose.submit')}
          </Button>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
};

export const createComposeRuleModal = (props: ComposeContentProps) =>
  createModal({
    content: <ComposeContent {...props} />,
    footer: null,
    maskClosable: false,
    styles: { content: { overflow: 'hidden', padding: 0 } },
    title: null,
    width: 'min(88vw, 720px)',
  });
