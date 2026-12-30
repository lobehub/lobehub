import { toast } from '@lobehub/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';

import { getActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useDetailContext } from '@/features/MCPPluginDetail/DetailProvider';
import { usePermission } from '@/hooks/usePermission';
import { useMarketAuth } from '@/layout/AuthProvider/MarketAuth';
import { useToolStore } from '@/store/tool';
import { pluginSelectors } from '@/store/tool/slices/plugin/selectors';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import {
  AUTO_INSTALL_PARAM,
  buildTryInChatUrl,
  ensureInboxPluginEnabled,
  isAutoInstallRequested,
  resolveAutoInstallAction,
} from './utils';

export const useMcpActionButton = () => {
  const { t } = useTranslation(['discover', 'plugin']);
  const { identifier, name, haveCloudEndpoint } = useDetailContext();
  const [isInstalling, setIsInstalling] = useState(false);
  const [isLaunching, setIsLaunching] = useState(false);
  const [isUninstalling, setIsUninstalling] = useState(false);
  const { allowed: canCreate, reason: createBlockedReason } = usePermission('create_content');
  const { allowed: canEdit, reason: editBlockedReason } = usePermission('edit_own_content');
  const { isAuthenticated, isLoading: isAuthLoading, signIn } = useMarketAuth();
  const isLogin = useUserStore(authSelectors.isLogin);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [installed, isInstalledPluginsConfirmed, installMCPPlugin, uninstallMCPPlugin] =
    useToolStore((s) => [
      pluginSelectors.isPluginInstalled(identifier!)(s),
      pluginSelectors.isInstalledPluginsServerConfirmed(s),
      s.installMCPPlugin,
      s.uninstallMCPPlugin,
    ]);

  const isCloudMcp = Boolean(haveCloudEndpoint);
  const autoInstallHandledRef = useRef<string | null>(null);

  const runInstall = useCallback(
    async ({ promptAuth }: { promptAuth: boolean }) => {
      if (!canCreate || !canEdit || !identifier) return false;

      if (isCloudMcp && !isAuthenticated) {
        if (!promptAuth) return false;
        try {
          await signIn('mcp');
        } catch {
          return false;
        }
      }

      setIsInstalling(true);
      try {
        const success = await installMCPPlugin(identifier);
        if (success) {
          toast.success(t('mcp.details.sidebar.installSuccess'));
        }
        return Boolean(success);
      } finally {
        setIsInstalling(false);
      }
    },
    [canCreate, canEdit, identifier, installMCPPlugin, isAuthenticated, isCloudMcp, signIn, t],
  );

  const installPlugin = useCallback(async () => {
    if (isInstalling) return;
    await runInstall({ promptAuth: true });
  }, [isInstalling, runInstall]);

  const uninstallPlugin = useCallback(async () => {
    if (!canEdit || !identifier || isUninstalling) return;
    setIsUninstalling(true);
    try {
      await uninstallMCPPlugin(identifier);
    } finally {
      setIsUninstalling(false);
    }
  }, [canEdit, identifier, isUninstalling, uninstallMCPPlugin]);

  const tryInChat = useCallback(async () => {
    if (!identifier || !canCreate || isLaunching) return;

    setIsLaunching(true);
    try {
      await ensureInboxPluginEnabled({
        canEdit,
        identifier,
        isLogin,
      });

      const prompt = t('mcp.details.sidebar.tryInChatPrompt', {
        name: name || identifier,
      });
      const targetUrl = buildTryInChatUrl({
        activeWorkspaceSlug: getActiveWorkspaceSlug(),
        message: prompt,
      });

      navigate(targetUrl);
    } finally {
      setIsLaunching(false);
    }
  }, [canCreate, canEdit, identifier, isLaunching, isLogin, name, navigate, t]);

  const hasAutoInstallParam = isAutoInstallRequested(searchParams);

  useEffect(() => {
    if (!hasAutoInstallParam || !identifier) return;
    if (autoInstallHandledRef.current === identifier) return;

    const decision = resolveAutoInstallAction({
      canCreate,
      canEdit,
      hasAutoInstallParam,
      identifier,
      installed,
      isAuthLoading,
      isAuthenticated,
      isCloudMcp,
      isInstalledPluginsConfirmed,
      isLogin,
    });

    if (decision === 'wait') return;

    autoInstallHandledRef.current = identifier;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(AUTO_INSTALL_PARAM);
        return next;
      },
      { replace: true },
    );

    if (decision === 'install') {
      void runInstall({ promptAuth: false });
    }
  }, [
    canCreate,
    canEdit,
    hasAutoInstallParam,
    identifier,
    installed,
    isAuthLoading,
    isAuthenticated,
    isCloudMcp,
    isInstalledPluginsConfirmed,
    isLogin,
    runInstall,
    setSearchParams,
  ]);

  const canInstall = canCreate && canEdit;
  const installBlockedReason = !canCreate
    ? createBlockedReason
    : !canEdit
      ? editBlockedReason
      : undefined;

  return {
    canCreate,
    canEdit,
    canInstall,
    createBlockedReason,
    editBlockedReason,
    identifier,
    installBlockedReason,
    installPlugin,
    installed,
    isAuthLoading,
    isInstalling,
    isLaunching,
    isUninstalling,
    tryInChat,
    uninstallPlugin,
  };
};
