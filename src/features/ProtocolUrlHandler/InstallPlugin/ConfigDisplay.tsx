'use client';

import { type McpInstallSchema } from '@lobechat/electron-client-ipc';
import { Block, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LinkIcon, Settings2Icon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import KeyValueEditor from '@/components/KeyValueEditor';

const styles = stylex.create({
  configEditor: {
    marginBlockStart: cssVar.marginSM,
  },
  configSection: {
    borderRadius: cssVar.borderRadius,
    marginBlockEnd: cssVar.marginLG,
    padding: cssVar.paddingSM,
  },
  configTitle: {
    alignItems: 'center',
    color: cssVar.colorTextHeading,
    display: 'flex',
    fontWeight: 600,
    gap: cssVar.marginXS,
    height: 24,
  },

  previewContainer: {
    paddingInline: cssVar.paddingXS,
  },

  previewItem: {
    alignItems: 'center',
    borderBlockEndColor: { ':not(:last-child)': cssVar.colorBorderSecondary, 'default': null },
    borderBlockEndStyle: { ':not(:last-child)': 'solid', 'default': null },
    borderBlockEndWidth: { ':not(:last-child)': 1, 'default': null },
    display: 'flex',
    justifyContent: 'space-between',
    paddingBlock: cssVar.paddingXS,
    paddingInline: 0,
  },

  previewLabel: {
    alignItems: 'center',
    color: cssVar.colorTextSecondary,
    display: 'flex',
    fontSize: cssVar.fontSizeSM,
    fontWeight: 500,
    gap: cssVar.marginXS,
  },

  previewValue: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderRadius: cssVar.borderRadiusSM,
    color: cssVar.colorText,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeSM,
    fontWeight: 600,
    paddingBlock: cssVar.paddingXXS,
    paddingInline: cssVar.paddingXS,
  },

  typeValue: {
    alignItems: 'center',
    display: 'flex',
    gap: cssVar.marginXS,
  },

  urlValue: {
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeSM,
    fontWeight: 500,
    maxWidth: 300,
    paddingBlock: cssVar.paddingXS,
    paddingInline: cssVar.paddingSM,
    // oxlint-disable-next-line @stylexjs/valid-styles -- the rule's list predates auto-phrase; the compiler emits it as written
    wordBreak: 'auto-phrase',
  },
});

interface ConfigDisplayProps {
  onConfigUpdate?: (updatedConfig: {
    env?: Record<string, string>;
    headers?: Record<string, string>;
  }) => void;
  schema: McpInstallSchema;
}

const ConfigDisplay = memo<ConfigDisplayProps>(({ schema, onConfigUpdate }) => {
  const { t } = useTranslation('plugin');

  // Local state management for config data
  const [currentEnv, setCurrentEnv] = useState<Record<string, string>>(schema.config.env || {});
  const [currentHeaders, setCurrentHeaders] = useState<Record<string, string>>(
    schema.config.headers || {},
  );

  // Handle environment variable updates
  const handleEnvUpdate = (newEnv: Record<string, string>) => {
    setCurrentEnv(newEnv);
    onConfigUpdate?.({ env: newEnv, headers: currentHeaders });
  };

  // Handle Headers updates
  const handleHeadersUpdate = (newHeaders: Record<string, string>) => {
    setCurrentHeaders(newHeaders);
    onConfigUpdate?.({ env: currentEnv, headers: newHeaders });
  };

  return (
    <Flexbox gap={16}>
      {/* Installation info */}
      <Block className={stylex.props(styles.configSection).className} variant={'outlined'}>
        <div {...stylex.props(styles.configTitle)}>
          <LinkIcon size="1em" />
          {t('protocolInstall.install.title')}
        </div>

        <div {...stylex.props(styles.previewContainer)}>
          {/* Connection type */}
          <div {...stylex.props(styles.previewItem)}>
            <span {...stylex.props(styles.previewLabel)}>
              {t('protocolInstall.config.type.label')}
            </span>
            <div {...stylex.props(styles.typeValue)}>
              <Text className={stylex.props(styles.previewValue).className}>
                {schema.config.type === 'stdio' ? 'STDIO' : 'HTTP'}
              </Text>
            </div>
          </div>

          {/* HTTP type shows URL */}
          {schema.config.type === 'http' && schema.config.url && (
            <div {...stylex.props(styles.previewItem)}>
              <span {...stylex.props(styles.previewLabel)}>{t('protocolInstall.config.url')}</span>
              <div {...stylex.props(styles.urlValue)}>{schema.config.url}</div>
            </div>
          )}

          {/* STDIO type shows command and args */}
          {schema.config.type === 'stdio' && (
            <>
              {schema.config.command && (
                <div {...stylex.props(styles.previewItem)}>
                  <span {...stylex.props(styles.previewLabel)}>
                    {t('protocolInstall.config.command')}
                  </span>
                  <span {...stylex.props(styles.previewValue)}>{schema.config.command}</span>
                </div>
              )}

              {schema.config.args && schema.config.args.length > 0 && (
                <div {...stylex.props(styles.previewItem)}>
                  <span {...stylex.props(styles.previewLabel)}>
                    {t('protocolInstall.config.args')}
                  </span>
                  <span {...stylex.props(styles.previewValue)}>{schema.config.args.join(' ')}</span>
                </div>
              )}
            </>
          )}
        </div>
      </Block>

      {/* Config info - directly use KeyValueEditor */}
      <Block className={stylex.props(styles.configSection).className} variant={'outlined'}>
        <div {...stylex.props(styles.configTitle)}>
          <Settings2Icon size="1em" />
          {schema.config.type === 'stdio'
            ? t('protocolInstall.config.env')
            : t('protocolInstall.config.headers')}
        </div>

        <div {...stylex.props(styles.configEditor)}>
          {/* HTTP type shows Headers */}
          {schema.config.type === 'http' && (
            <KeyValueEditor
              addButtonText={t('protocolInstall.config.addHeaders')}
              style={{ border: 'none' }}
              value={currentHeaders}
              onChange={handleHeadersUpdate}
            />
          )}

          {/* STDIO type shows environment variables */}
          {schema.config.type === 'stdio' && (
            <KeyValueEditor
              addButtonText={t('protocolInstall.config.addEnv')}
              style={{ border: 'none' }}
              value={currentEnv}
              onChange={handleEnvUpdate}
            />
          )}
        </div>
      </Block>
    </Flexbox>
  );
});

ConfigDisplay.displayName = 'ConfigDisplay';

export default ConfigDisplay;
