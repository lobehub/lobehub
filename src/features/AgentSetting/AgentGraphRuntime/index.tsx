'use client';

import type { AgentGraph, LobeAgentChatConfig } from '@lobechat/types';
import { AgentGraphSchema } from '@lobechat/types/agent/graph';
import { Alert, Button, Flexbox, Switch, TextArea } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

import { useStore } from '../store';
import { selectors } from '../store/selectors';

const styles = stylex.create({
  actions: { justifyContent: 'flex-end' },
  editor: { fontFamily: cssVar.fontFamilyCode },
  item: {
    padding: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  itemDesc: { margin: '0', fontSize: '13px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
  itemTitle: {
    margin: '0',
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 600,
    color: cssVar.colorText,
  },
});

const formatGraph = (graph?: AgentGraph | null) => (graph ? JSON.stringify(graph, null, 2) : '');

const AgentGraphRuntime = memo(() => {
  const { t } = useTranslation('setting');
  const config = useStore(selectors.currentAgentConfig, isEqual);
  const [disabled, updateConfig] = useStore((s) => [s.disabled, s.setAgentConfig]);
  // Legacy rows may still store the graph on chatConfig until their next write
  // migrates it. The server keeps running those via the legacy fallback, so the
  // editor must show the effective config — otherwise an actively-running graph
  // agent would render as disabled with an empty snapshot.
  const legacyChatConfig = config.chatConfig as
    (LobeAgentChatConfig & { enableGraphMode?: boolean; graph?: AgentGraph | null }) | undefined;
  const initialEnabled =
    config.agencyConfig?.enableGraphMode === true || legacyChatConfig?.enableGraphMode === true;
  const initialGraphText = useMemo(
    () => formatGraph(config.agencyConfig?.graph ?? legacyChatConfig?.graph),
    [config.agencyConfig?.graph, legacyChatConfig?.graph],
  );

  const [enabled, setEnabled] = useState(initialEnabled);
  const [graphText, setGraphText] = useState(initialGraphText);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(initialEnabled);
    setGraphText(initialGraphText);
    setError(undefined);
  }, [initialEnabled, initialGraphText]);

  const isDirty = enabled !== initialEnabled || graphText !== initialGraphText;

  const handleSave = useCallback(async () => {
    if (disabled) return;

    const trimmedGraphText = graphText.trim();
    if (enabled && !trimmedGraphText) {
      setError(t('settingGraphRuntime.validation.required'));
      return;
    }

    let graph: AgentGraph | undefined;

    if (trimmedGraphText) {
      let parsedGraph: unknown;

      try {
        parsedGraph = JSON.parse(trimmedGraphText);
      } catch {
        setError(t('settingGraphRuntime.validation.invalidJson'));
        return;
      }

      const graphResult = AgentGraphSchema.safeParse(parsedGraph);

      if (!graphResult.success) {
        setError(
          t('settingGraphRuntime.validation.invalidGraph', {
            error:
              graphResult.error.issues[0]?.message || t('settingGraphRuntime.validation.unknown'),
          }),
        );
        return;
      }

      graph = graphResult.data;
    }

    setError(undefined);
    setSaving(true);

    try {
      await updateConfig({
        agencyConfig: { enableGraphMode: enabled, graph: graph ?? null },
      });
    } finally {
      setSaving(false);
    }
  }, [disabled, enabled, graphText, t, updateConfig]);

  return (
    <Flexbox gap={16} width={'100%'}>
      <Flexbox horizontal align={'center'} className={stylex.props(styles.item).className} gap={16}>
        <Flexbox flex={1} gap={4}>
          <h3 {...stylex.props(styles.itemTitle)}>{t('settingGraphRuntime.enabled.title')}</h3>
          <p {...stylex.props(styles.itemDesc)}>{t('settingGraphRuntime.enabled.desc')}</p>
        </Flexbox>
        <Switch
          checked={enabled}
          disabled={disabled}
          onChange={(checked) => {
            setEnabled(checked);
            setError(undefined);
          }}
        />
      </Flexbox>

      <Flexbox className={stylex.props(styles.item).className} gap={12}>
        <Flexbox gap={4}>
          <h3 {...stylex.props(styles.itemTitle)}>{t('settingGraphRuntime.snapshot.title')}</h3>
          <p {...stylex.props(styles.itemDesc)}>{t('settingGraphRuntime.snapshot.desc')}</p>
        </Flexbox>
        <TextArea
          className={stylex.props(styles.editor).className}
          disabled={disabled}
          placeholder={t('settingGraphRuntime.snapshot.placeholder')}
          rows={16}
          value={graphText}
          onChange={(event) => {
            setGraphText(event.target.value);
            setError(undefined);
          }}
        />
      </Flexbox>

      {error && <Alert showIcon title={error} type="error" />}

      <Flexbox horizontal className={stylex.props(styles.actions).className}>
        <Button
          disabled={disabled || !isDirty}
          loading={saving}
          variant={'primary'}
          onClick={handleSave}
        >
          {t('save', { ns: 'common' })}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

export default AgentGraphRuntime;
