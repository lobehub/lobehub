'use client';

import { isDesktop } from '@lobechat/const';
import { type BinaryStatus, type ClaudeAuthStatus } from '@lobechat/electron-client-ipc';
import type { HeterogeneousProviderConfig } from '@lobechat/types';
import {
  ActionIcon,
  Button,
  CopyButton,
  Flexbox,
  Icon,
  Input,
  Spin,
  Tag,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckCircle2, KeyRound, PencilLine, RefreshCw, XCircle } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import HeterogeneousAgentStatusGuide from '@/features/Electron/HeterogeneousAgent/StatusGuide';
import {
  getHeterogeneousAgentClientConfig,
  isExternalAgentType,
  isLocalRuntimeHeterogeneousType,
} from '@/features/HeterogeneousAgent/clientConfig';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { binaryService } from '@/services/electron/binary';
import { useAiInfraStore } from '@/store/aiInfra';
import { aiProviderSelectors } from '@/store/aiInfra/slices/aiProvider/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { commandFieldMarker } from './markers.stylex';

const COMMAND_LINE_HEIGHT = 28;

const styles = stylex.create({
  card: {
    paddingBlockStart: densityTokens['--lobe-density-card-padding'],
    paddingBlockEnd: '4px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  cardHeader: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  cardTitleWrap: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: '8px',
    minWidth: 0,
  },
  cardTitle: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
  },
  metaRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    alignItems: 'center',
    minWidth: 0,
  },
  metaText: {
    fontSize: '13px',
    color: cssVar.colorTextSecondary,
  },
  pathWrap: {
    display: 'flex',
    gap: '4px',
    alignItems: 'center',
    minWidth: 0,
    maxWidth: '100%',
  },
  detailList: {
    marginBlockStart: '4px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  // Every child of a detail list is a row, so "not the first child" is "a row after a row".
  detailRow: {
    display: 'flex',
    gap: densityTokens['--lobe-density-section-gap'],
    alignItems: 'center',
    minHeight: '48px',
    paddingBlock: '8px',
    borderBlockStartWidth: { 'default': null, ':not(:first-child)': '1px' },
    borderBlockStartStyle: { 'default': null, ':not(:first-child)': 'solid' },
    borderBlockStartColor: { 'default': null, ':not(:first-child)': cssVar.colorBorderSecondary },
  },
  detailLabel: {
    flexShrink: 0,
    width: '96px',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  detailContent: {
    display: 'flex',
    flex: '1',
    flexWrap: 'wrap',
    gap: '8px',
    alignItems: 'center',
    minWidth: 0,
    height: `${COMMAND_LINE_HEIGHT}px`,
  },
  commandInput: {
    width: '100%',
    height: `${COMMAND_LINE_HEIGHT}px`,
    borderRadius: '999px',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: densityTokens['--lobe-density-font-size'],
  },
  commandInputWrap: {
    display: 'flex',
    alignItems: 'center',
    width: 'min(320px, 100%)',
    maxWidth: '100%',
    height: `${COMMAND_LINE_HEIGHT}px`,
  },
  commandDisplay: {
    display: 'inline-flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    maxWidth: '100%',
    height: `${COMMAND_LINE_HEIGHT}px`,
    paddingBlock: 0,
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '999px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  // Hidden until the command row is hovered.
  commandEditButton: {
    pointerEvents: {
      default: 'none',
      [stylex.when.ancestor(':hover', commandFieldMarker)]: 'auto',
    },
    opacity: { default: 0, [stylex.when.ancestor(':hover', commandFieldMarker)]: 1 },
    transitionProperty: 'opacity',
    transitionDuration: '0.2s',
    transitionTimingFunction: 'ease',
  },
  commandText: {
    minWidth: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: '20px',
    color: cssVar.colorText,
  },
  accountValue: {
    fontSize: '15px',
    color: cssVar.colorText,
  },
  path: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  unavailableText: {
    fontSize: '13px',
    color: cssVar.colorTextSecondary,
  },
});

interface HeterogeneousAgentStatusCardProps {
  onCommandChange?: (command: string) => Promise<void> | void;
  provider: HeterogeneousProviderConfig;
}

const LocalRuntimeStatusCard = memo<{ provider: HeterogeneousProviderConfig }>(({ provider }) => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const keyVault = useAiInfraStore(aiProviderSelectors.providerKeyVaults('deepseek'));
  const configured = Boolean(keyVault?.apiKey);
  const providerConfig = getHeterogeneousAgentClientConfig(provider.type);
  const AgentIcon = providerConfig?.icon;

  return (
    <Flexbox {...stylex.props(styles.card)} gap={12}>
      <div {...stylex.props(styles.cardHeader)}>
        <div {...stylex.props(styles.cardTitleWrap)}>
          <div {...stylex.props(styles.cardTitle)}>
            {AgentIcon && <AgentIcon size="1em" />}
            <Text strong>{providerConfig?.title || provider.type}</Text>
          </div>
          <Flexbox horizontal align="center" {...stylex.props(styles.metaRow)} gap={8}>
            <Tag color="success" style={{ marginInlineEnd: 0 }}>
              {t('heterogeneousStatus.runtime.bundled')}
            </Tag>
            <Text {...stylex.props(styles.metaText)}>
              {t('heterogeneousStatus.runtime.description')}
            </Text>
          </Flexbox>
        </div>
      </div>
      <div {...stylex.props(styles.detailList)}>
        <div {...stylex.props(styles.detailRow)}>
          <Text {...stylex.props(styles.detailLabel)}>{t('heterogeneousStatus.auth.label')}</Text>
          <Flexbox horizontal align="center" flex={1} gap={8} justify="space-between">
            <Flexbox horizontal align="center" gap={8}>
              <Icon
                color={configured ? 'var(--lobe-color-success)' : 'var(--lobe-color-warning)'}
                icon={configured ? CheckCircle2 : KeyRound}
              />
              <Text>
                {t(
                  configured
                    ? 'heterogeneousStatus.runtime.keyReady'
                    : 'heterogeneousStatus.runtime.keyMissing',
                )}
              </Text>
            </Flexbox>
            <Button size="small" onClick={() => navigate('/settings/provider/deepseek')}>
              {t('heterogeneousStatus.runtime.configure')}
            </Button>
          </Flexbox>
        </div>
      </div>
    </Flexbox>
  );
});

const CliHeterogeneousAgentStatusCard = memo<HeterogeneousAgentStatusCardProps>(
  ({ provider, onCommandChange }) => {
    const { t } = useTranslation('setting');
    const navigate = useWorkspaceAwareNavigate();
    const { allowed: canEdit } = usePermission('edit_own_content');
    const providerConfig = getHeterogeneousAgentClientConfig(provider.type);
    const defaultCommand =
      providerConfig && 'defaultCommand' in providerConfig ? providerConfig.defaultCommand : '';
    const resolvedCommand = provider.command?.trim() || defaultCommand;
    const isUsingCustomCommand = resolvedCommand !== defaultCommand;
    const [status, setStatus] = useState<BinaryStatus | undefined>();
    const [auth, setAuth] = useState<ClaudeAuthStatus | null>(null);
    const [commandInput, setCommandInput] = useState(resolvedCommand);
    const [detecting, setDetecting] = useState(true);
    const [isEditingCommand, setIsEditingCommand] = useState(false);
    const [savingCommand, setSavingCommand] = useState(false);
    const commandInputRef = useRef<HTMLInputElement | null>(null);
    const authMode = provider.authMode ?? 'subscription';
    const displayName = providerConfig?.title || provider.type;
    const AgentIcon = providerConfig?.icon;
    const showCliInstallGuide =
      (provider.type === 'amp' ||
        provider.type === 'claude-code' ||
        provider.type === 'codebuddy' ||
        provider.type === 'codex' ||
        provider.type === 'copilot' ||
        provider.type === 'cursor' ||
        provider.type === 'droid' ||
        provider.type === 'devin' ||
        provider.type === 'kimi-code' ||
        provider.type === 'opencode' ||
        provider.type === 'pi' ||
        provider.type === 'qoder' ||
        provider.type === 'trae') &&
      !detecting &&
      !status?.available &&
      !isUsingCustomCommand;

    const detect = useCallback(async () => {
      // Remote platform agents (openclaw, hermes, …) have no local CLI to detect.
      if (isExternalAgentType(provider.type) || !isDesktop || !resolvedCommand) {
        setDetecting(false);
        return;
      }

      setDetecting(true);
      try {
        const result = await binaryService.detectHeterogeneousAgentCommand({
          agentType: provider.type,
          command: resolvedCommand,
        });
        setStatus(result);
        if (!result.available) setAuth(null);
      } catch (error) {
        console.error('[HeterogeneousAgentStatusCard] Failed to detect CLI:', error);
        setStatus({ available: false, error: (error as Error).message });
        setAuth(null);
      } finally {
        setDetecting(false);
      }
    }, [provider.type, resolvedCommand]);

    useEffect(() => {
      void detect();
    }, [detect]);

    useEffect(() => {
      if (provider.type !== 'claude-code' || authMode !== 'subscription' || !status?.available) {
        setAuth(null);
        return;
      }

      // Keep the last subscription account visible while a redetect is in flight.
      if (detecting) return;

      let cancelled = false;
      void (async () => {
        try {
          const result = await binaryService.getClaudeAuthStatus(resolvedCommand);
          if (!cancelled) setAuth(result);
        } catch (error) {
          console.warn('[HeterogeneousAgentStatusCard] Failed to get Claude auth status:', error);
          if (!cancelled) setAuth(null);
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [authMode, detecting, provider.type, resolvedCommand, status?.available]);

    useEffect(() => {
      setCommandInput(resolvedCommand);
    }, [resolvedCommand]);

    useEffect(() => {
      if (!isEditingCommand) return;

      const focusCommandInput = () => {
        commandInputRef.current?.focus();
        commandInputRef.current?.select();
      };

      const timer = window.setTimeout(focusCommandInput, 0);

      return () => {
        window.clearTimeout(timer);
      };
    }, [isEditingCommand]);

    const startEditingCommand = useCallback(() => {
      if (!canEdit) return;
      if (savingCommand) return;

      setCommandInput(resolvedCommand);
      setIsEditingCommand(true);
    }, [canEdit, resolvedCommand, savingCommand]);

    const cancelEditingCommand = useCallback(() => {
      setCommandInput(resolvedCommand);
      setIsEditingCommand(false);
    }, [resolvedCommand]);

    const commitCommand = useCallback(async () => {
      if (!canEdit) return;

      const normalizedCommand = commandInput.trim() || defaultCommand;
      setCommandInput(normalizedCommand);

      if (!normalizedCommand || normalizedCommand === resolvedCommand || savingCommand) {
        setIsEditingCommand(false);
        return;
      }

      try {
        setSavingCommand(true);
        await onCommandChange?.(normalizedCommand);
        setIsEditingCommand(false);
      } finally {
        setSavingCommand(false);
      }
    }, [canEdit, commandInput, defaultCommand, onCommandChange, resolvedCommand, savingCommand]);

    const renderStatusTag = () => {
      if (detecting) {
        return (
          <Tag color="default" style={{ marginInlineEnd: 0 }}>
            {t('settingSystemTools.detecting')}
          </Tag>
        );
      }

      if (!status || !status.available) {
        return (
          <Tag color="error" style={{ marginInlineEnd: 0 }}>
            {t('settingSystemTools.status.unavailable')}
          </Tag>
        );
      }

      return (
        <Tag color="success" style={{ marginInlineEnd: 0 }}>
          {t('settingSystemTools.status.available')}
        </Tag>
      );
    };

    const renderStatusMeta = () => {
      if (detecting) {
        return (
          <Flexbox horizontal align="center" gap={8}>
            <Spin size="small" style={{ opacity: 0.6 }} />
            <Text {...stylex.props(styles.metaText)}>
              {t('heterogeneousStatus.detecting', { name: displayName })}
            </Text>
          </Flexbox>
        );
      }

      if (!status || !status.available) {
        return (
          <Flexbox horizontal align="center" gap={8} style={{ flexWrap: 'wrap', fontSize: 13 }}>
            <Icon color="var(--lobe-color-error)" icon={XCircle} />
            <Text {...stylex.props(styles.unavailableText)}>
              {t('heterogeneousStatus.unavailable', { name: displayName })}
            </Text>
          </Flexbox>
        );
      }

      return (
        <Flexbox horizontal align="center" {...stylex.props(styles.metaRow)} gap={8}>
          {status.version && (
            <Tag color="processing" style={{ marginInlineEnd: 0 }}>
              {status.version}
            </Tag>
          )}
          {status.path && (
            <Tooltip title={status.path}>
              <Flexbox horizontal align="center" {...stylex.props(styles.pathWrap)} gap={4}>
                <Text ellipsis {...stylex.props(styles.path)}>
                  {status.path}
                </Text>
                <CopyButton content={status.path} size="small" />
              </Flexbox>
            </Tooltip>
          )}
        </Flexbox>
      );
    };

    const renderCommandEditor = () => {
      return (
        <div {...stylex.props(styles.detailRow, commandFieldMarker)}>
          <Text {...stylex.props(styles.detailLabel)}>
            {t('heterogeneousStatus.command.label')}
          </Text>
          <div {...stylex.props(styles.detailContent)}>
            {isEditingCommand ? (
              <div {...stylex.props(styles.commandInputWrap)}>
                <Input
                  {...stylex.props(styles.commandInput)}
                  disabled={!canEdit || savingCommand}
                  placeholder={t('heterogeneousStatus.command.placeholder')}
                  ref={commandInputRef}
                  value={commandInput}
                  onBlur={() => {
                    void commitCommand();
                  }}
                  onChange={(event) => {
                    setCommandInput(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelEditingCommand();
                      return;
                    }

                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void commitCommand();
                    }
                  }}
                />
              </div>
            ) : (
              <div {...stylex.props(styles.commandDisplay)}>
                <Text ellipsis {...stylex.props(styles.commandText)}>
                  {resolvedCommand}
                </Text>
              </div>
            )}
            {!isEditingCommand && !savingCommand && (
              <Tooltip title={t('heterogeneousStatus.command.edit')}>
                <ActionIcon
                  aria-label={t('heterogeneousStatus.command.edit')}
                  {...stylex.props(styles.commandEditButton)}
                  disabled={!canEdit}
                  icon={PencilLine}
                  size="small"
                  onClick={startEditingCommand}
                />
              </Tooltip>
            )}
          </div>
        </div>
      );
    };

    const renderSubscriptionAccount = () => {
      if (
        provider.type !== 'claude-code' ||
        authMode !== 'subscription' ||
        detecting ||
        !status?.available ||
        !auth?.loggedIn
      )
        return null;

      return (
        <>
          <div {...stylex.props(styles.detailRow)}>
            <Text {...stylex.props(styles.detailLabel)}>
              {t('heterogeneousStatus.account.label')}
            </Text>
            <Flexbox horizontal align="center" gap={8} style={{ flexWrap: 'wrap' }}>
              {auth.email && (
                <Text ellipsis {...stylex.props(styles.accountValue)}>
                  {auth.email}
                </Text>
              )}
            </Flexbox>
          </div>
          {auth.subscriptionType && (
            <div {...stylex.props(styles.detailRow)}>
              <Text {...stylex.props(styles.detailLabel)}>
                {t('heterogeneousStatus.plan.label')}
              </Text>
              <Flexbox horizontal align="center" gap={8} style={{ flexWrap: 'wrap' }}>
                <Text {...stylex.props(styles.accountValue)}>
                  {auth.subscriptionType.toUpperCase()}
                </Text>
              </Flexbox>
            </div>
          )}
        </>
      );
    };

    return (
      <Flexbox {...stylex.props(styles.card)} gap={12}>
        <div {...stylex.props(styles.cardHeader)}>
          <div {...stylex.props(styles.cardTitleWrap)}>
            <div {...stylex.props(styles.cardTitle)}>
              {AgentIcon && <AgentIcon size="1em" />}
              <Text strong>{`${displayName} CLI`}</Text>
            </div>
            <div {...stylex.props(styles.metaRow)}>
              {renderStatusTag()}
              {renderStatusMeta()}
            </div>
          </div>
          <Tooltip title={t('heterogeneousStatus.redetect')}>
            <ActionIcon
              aria-label={t('heterogeneousStatus.redetect')}
              disabled={detecting}
              icon={RefreshCw}
              loading={detecting}
              size="small"
              onClick={detect}
            />
          </Tooltip>
        </div>
        <div {...stylex.props(styles.detailList)}>
          {renderCommandEditor()}
          {renderSubscriptionAccount()}
        </div>
        {showCliInstallGuide && (
          <HeterogeneousAgentStatusGuide
            agentType={provider.type}
            variant={'embedded'}
            onOpenSystemTools={() => navigate('/settings/system-tools')}
          />
        )}
      </Flexbox>
    );
  },
);

CliHeterogeneousAgentStatusCard.displayName = 'CliHeterogeneousAgentStatusCard';

const HeterogeneousAgentStatusCard = memo<HeterogeneousAgentStatusCardProps>((props) =>
  isLocalRuntimeHeterogeneousType(props.provider.type) ? (
    <LocalRuntimeStatusCard provider={props.provider} />
  ) : (
    <CliHeterogeneousAgentStatusCard {...props} />
  ),
);

HeterogeneousAgentStatusCard.displayName = 'HeterogeneousAgentStatusCard';

export default HeterogeneousAgentStatusCard;
