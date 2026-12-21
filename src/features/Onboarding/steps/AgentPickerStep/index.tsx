'use client';

import { Button, cssVar, Flexbox, Text } from '@lobehub/ui';
import { Undo2Icon } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useOnboardingAgentTemplates } from '@/hooks/useOnboardingAgentTemplates';
import { installMarketplaceAgents } from '@/services/installMarketplaceAgents';
import {
  trackOnboardingCompleted,
  trackOnboardingMarketplacePicked,
  trackOnboardingMarketplaceShown,
  trackOnboardingStepCompleted,
} from '@/services/onboardingMetrics';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import type { AgentTemplate, MarketplaceCategory } from '@/types/agentTemplate';
import { resolvePostOnboardingTargetUrl } from '@/utils/onboardingRedirect';

import LobeMessage from '../../components/LobeMessage';
import { interestsToCategoryHints } from '../../interestCategoryMap';
import AgentCard from './AgentCard';
import CategoryFilter, { type ActiveCategory } from './CategoryFilter';
import AgentPickerSkeleton from './Skeleton';
import { getStarterAgents, installStarterAgents } from './starterAgents';
import { styles } from './style';
import { getTemplatesByCategoryPriority } from './templatePriority';

interface AgentPickerStepProps {
  onBack: () => void;
}

const EMPTY_TEMPLATES: AgentTemplate[] = [];

const AgentPickerStep = memo<AgentPickerStepProps>(({ onBack }) => {
  const { t } = useTranslation('onboarding');
  const { t: tTool } = useTranslation('tool');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isAgentSkipEntry = searchParams.get('entry') === 'skip';
  const showBack = !isAgentSkipEntry;
  const completionFlow = isAgentSkipEntry ? 'agent' : 'classic';

  const finishOnboarding = useUserStore((s) => s.finishOnboarding);
  const interests = useUserStore(userProfileSelectors.interests);

  const categoryHints = useMemo(() => interestsToCategoryHints(interests), [interests]);
  const [requestId] = useState(() => Math.random().toString(36).slice(2));

  const workspaceId = useActiveWorkspaceId();
  const { data, error, isLoading, isValidating, mutate } = useOnboardingAgentTemplates();
  const catalogFailed = !!error && !data?.length;
  const starters = useMemo(
    () => (catalogFailed && !workspaceId ? getStarterAgents(t) : undefined),
    [catalogFailed, t, workspaceId],
  );
  const allTemplates = starters ?? data ?? EMPTY_TEMPLATES;

  const orderedTemplates = useMemo(
    () => getTemplatesByCategoryPriority(allTemplates, categoryHints),
    [allTemplates, categoryHints],
  );

  const availableCategories = useMemo(() => {
    const seen = new Set<MarketplaceCategory>();
    const result: MarketplaceCategory[] = [];
    for (const tpl of orderedTemplates) {
      if (seen.has(tpl.category)) continue;
      seen.add(tpl.category);
      result.push(tpl.category);
    }
    return result;
  }, [orderedTemplates]);

  const [active, setActive] = useState<ActiveCategory>('all');
  const category = active === 'all' || availableCategories.includes(active) ? active : 'all';
  const visibleTemplates = useMemo(
    () =>
      category === 'all'
        ? orderedTemplates
        : orderedTemplates.filter((tpl) => tpl.category === category),
    [category, orderedTemplates],
  );

  const pendingRef = useRef(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [installError, setInstallError] = useState(false);
  const selectedTemplateIds = [...selected].filter((id) =>
    allTemplates.some((tpl) => tpl.id === id),
  );
  const toggle = useCallback((id: string) => {
    if (pendingRef.current) return;
    setInstallError(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const [pending, setPending] = useState<'continue' | 'skip'>();

  const [retryFailed, setRetryFailed] = useState(false);
  const retryCatalog = async () => {
    setRetryFailed(false);
    try {
      const refreshed = await mutate();
      if (!refreshed) setRetryFailed(true);
    } catch {
      setRetryFailed(true);
    }
  };

  const source = starters ? 'bundled' : 'marketplace';
  const shownRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!allTemplates.length || shownRef.current === source) return;
    shownRef.current = source;
    trackOnboardingMarketplaceShown({ categoryHints, requestId, source });
  }, [allTemplates.length, categoryHints, requestId, source]);

  const finish = useCallback(
    async (action: 'continue' | 'skip', selectedCount: number) => {
      await finishOnboarding();
      trackOnboardingStepCompleted({
        action,
        entry: isAgentSkipEntry ? 'agent_skip' : 'classic',
        flow: completionFlow,
        selectedCount,
        step: 'agentpicker',
        stepIndex: 4,
      });
      // Restore the original signup target (threaded through onboarding), if any
      const targetUrl = resolvePostOnboardingTargetUrl();
      trackOnboardingCompleted({ flow: completionFlow, targetUrl });
      navigate(targetUrl);
    },
    [completionFlow, finishOnboarding, isAgentSkipEntry, navigate],
  );

  const handleSkip = useCallback(async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending('skip');
    await finish('skip', 0);
  }, [finish]);

  const handleContinue = async () => {
    if (pendingRef.current || selectedTemplateIds.length === 0) return;
    pendingRef.current = true;
    setPending('continue');
    setInstallError(false);

    try {
      trackOnboardingMarketplacePicked({ categoryHints, requestId, selectedTemplateIds, source });
      if (starters) {
        await installStarterAgents(starters.filter(({ id }) => selected.has(id)));
      } else {
        const result = await installMarketplaceAgents(selectedTemplateIds);
        // The market batch can resolve with individual failures.
        if (
          result.installedAgentIds.length + result.skippedAgentIds.length <
          selectedTemplateIds.length
        ) {
          setInstallError(true);
          return;
        }
      }
      await finish('continue', selectedTemplateIds.length);
    } catch (cause) {
      console.error('[AgentPickerStep] install failed', cause);
      setInstallError(true);
    } finally {
      pendingRef.current = false;
      setPending(undefined);
    }
  };

  const handleBack = useCallback(() => {
    if (pendingRef.current) return;
    onBack();
  }, [onBack]);

  const showLoading = isLoading && !catalogFailed && allTemplates.length === 0;
  const showEmpty = !isLoading && visibleTemplates.length === 0;

  return (
    <Flexbox gap={16}>
      <LobeMessage
        sentences={[t('agentPicker.title'), t('agentPicker.title2'), t('agentPicker.title3')]}
      />
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <Text fontSize={14} type={'secondary'}>
          {starters ? t('agentPicker.starter.hint') : t('agentPicker.subtitle')}
        </Text>
        {catalogFailed && retryFailed && !isValidating && (
          <Text role="alert" type="danger">
            {t('agentPicker.retryFailed')}
          </Text>
        )}
        {catalogFailed && selectedTemplateIds.length === 0 && (
          <Button
            disabled={!!pending}
            loading={isValidating}
            size={'small'}
            variant={'text'}
            onClick={retryCatalog}
          >
            {t('agentPicker.retry')}
          </Button>
        )}
      </Flexbox>

      {showLoading ? (
        <AgentPickerSkeleton />
      ) : showEmpty ? (
        <div className={styles.empty}>
          {error
            ? tTool('agentMarketplace.picker.failedToLoad')
            : tTool('agentMarketplace.picker.empty')}
        </div>
      ) : (
        <>
          <CategoryFilter
            active={category}
            allLabel={t('agentPicker.allCategories')}
            categories={availableCategories}
            onChange={setActive}
          />
          <div className={styles.scrollArea}>
            <div className={styles.grid}>
              {visibleTemplates.map((tpl) => (
                <AgentCard
                  key={tpl.id}
                  selected={selected.has(tpl.id)}
                  template={tpl}
                  onToggle={toggle}
                />
              ))}
            </div>
          </div>
        </>
      )}

      {installError && (
        <Text role="alert" type={'danger'}>
          {t('agentPicker.installError')}
        </Text>
      )}
      <div className={styles.footer}>
        {showBack ? (
          <Button
            disabled={!!pending}
            icon={Undo2Icon}
            style={{ color: cssVar.colorTextDescription }}
            variant={'ghost'}
            onClick={handleBack}
          >
            {t('back')}
          </Button>
        ) : (
          <span />
        )}
        <div className={styles.footerActions}>
          <Button disabled={!!pending} variant={'ghost'} onClick={() => void handleSkip()}>
            {t('agentPicker.skip')}
          </Button>
          <Button
            disabled={selectedTemplateIds.length === 0 || pending === 'skip'}
            loading={pending === 'continue'}
            variant={'primary'}
            onClick={() => void handleContinue()}
          >
            {`${t('agentPicker.continue')} (${selectedTemplateIds.length})`}
          </Button>
        </div>
      </div>
    </Flexbox>
  );
});

AgentPickerStep.displayName = 'AgentPickerStep';

export default AgentPickerStep;
