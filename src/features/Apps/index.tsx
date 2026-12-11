'use client';

import { DOWNLOAD_URL, isDesktop } from '@lobechat/const';
import { Button, Flexbox, Tag, Text } from '@lobehub/ui';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { marketplaceAppPath } from '@/features/Marketplace/paths';
import { PlatformAvatar, SUPPORTED_MESSENGER_PLATFORMS } from '@/features/Messenger/constants';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useIsMobile } from '@/hooks/useIsMobile';
import { usePWAInstall } from '@/hooks/usePWAInstall';

import { CLI_INSTALL_COMMAND } from './const';
import { CliScene, DesktopScene, MobileScene } from './scenes';
import { styles } from './style';

const openExternal = (url: string) => {
  window.open(url, '_blank', 'noopener,noreferrer');
};

const DESKTOP_FEATURES = ['files', 'tools', 'focus'] as const;

const AppsPage = () => {
  const { t } = useTranslation(['setting', 'common']);
  const navigate = useWorkspaceAwareNavigate();
  const mobile = useIsMobile();
  const { canInstall, install } = usePWAInstall();
  const [copied, setCopied] = useState(false);
  const browserInstall = canInstall && (
    <Button onClick={install}>{t('installPWA', { ns: 'common' })}</Button>
  );

  const copyInstallCommand = async () => {
    try {
      await navigator.clipboard.writeText(CLI_INSTALL_COMMAND);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch (error) {
      console.error(error);
      setCopied(false);
    }
  };

  return (
    <div className={styles.page}>
      <main className={styles.content}>
        <h1 className={styles.headline}>{t('apps.title')}</h1>

        <div className={styles.grid}>
          <article className={`${styles.card} ${styles.spanFull}`}>
            <div className={styles.heroInner}>
              <div className={styles.cardBody}>
                <div style={{ alignItems: 'center', display: 'flex', gap: 10 }}>
                  <h2 className={styles.cardTitle}>{t('apps.desktop.title')}</h2>
                  {isDesktop && (
                    <Tag icon={<Check size="1em" />} size="small">
                      {t('apps.desktop.inUse')}
                    </Tag>
                  )}
                </div>
                <Text style={{ marginTop: 8 }} type="secondary">
                  {t(isDesktop ? 'apps.desktop.inUseDesc' : 'apps.desktop.desc')}
                </Text>
                <ul className={styles.bullets}>
                  {DESKTOP_FEATURES.map((feature) => (
                    <li key={feature}>
                      <strong>{t(`apps.desktop.features.${feature}.label`)}</strong>
                      {' — '}
                      {t(`apps.desktop.features.${feature}.desc`)}
                    </li>
                  ))}
                </ul>
                {!isDesktop && (
                  <Flexbox horizontal className={styles.ctaRow} gap={8} wrap="wrap">
                    <Button variant="primary" onClick={() => openExternal(DOWNLOAD_URL.default)}>
                      {t('apps.desktop.cta')}
                    </Button>
                    {!mobile && browserInstall}
                  </Flexbox>
                )}
              </div>
              <DesktopScene />
            </div>
          </article>

          <article className={styles.card}>
            <div className={styles.cardBody}>
              <h2 className={styles.cardTitle}>{t('apps.mobile.title')}</h2>
              <Text style={{ marginTop: 8 }} type="secondary">
                {t('apps.mobile.desc')}
              </Text>
              <Flexbox horizontal className={styles.ctaRow} gap={8} wrap="wrap">
                <Button onClick={() => openExternal(DOWNLOAD_URL.mobile)}>
                  {t('apps.mobile.cta')}
                </Button>
                {mobile && browserInstall}
              </Flexbox>
            </div>
            <MobileScene />
          </article>

          <article className={styles.card}>
            <div className={styles.cardBody} style={{ paddingBottom: 20 }}>
              <h2 className={styles.cardTitle}>{t('apps.messenger.title')}</h2>
              <Text style={{ marginTop: 8 }} type="secondary">
                {t('apps.messenger.desc')}
              </Text>
            </div>
            {SUPPORTED_MESSENGER_PLATFORMS.map((platform) => (
              <div className={styles.channelRow} key={platform.id}>
                <PlatformAvatar platform={platform.id} size={32} />
                <Text style={{ flex: 1 }} weight={500}>
                  {platform.name}
                </Text>
                <Button
                  icon={ArrowUpRight}
                  iconPosition="end"
                  size="small"
                  onClick={() => navigate(marketplaceAppPath(platform.id))}
                >
                  {t('apps.messenger.openApp')}
                </Button>
              </div>
            ))}
          </article>

          <article className={`${styles.card} ${styles.spanFull}`}>
            <div className={styles.cliInner}>
              <div className={styles.cardBody}>
                <h2 className={styles.cardTitle}>{t('apps.cli.title')}</h2>
                <Text style={{ marginTop: 8 }} type="secondary">
                  {t('apps.cli.desc')}
                </Text>
                <div className={styles.command}>
                  {CLI_INSTALL_COMMAND}
                  <Button icon={copied ? Check : Copy} size="small" onClick={copyInstallCommand}>
                    {copied ? t('apps.cli.copied') : t('apps.cli.copy')}
                  </Button>
                </div>
              </div>
              <CliScene />
            </div>
          </article>
        </div>
      </main>
    </div>
  );
};

export default AppsPage;
