import { type LobeToolCustomPlugin, type McpConnectVia } from '@lobechat/types';
import { isDeviceOnlyMcpEndpoint } from '@lobechat/utils/mcpEndpoint';
import {
  Alert,
  Button,
  Divider,
  Flexbox,
  Input,
  InputPassword,
  RadioGroup,
  Text,
} from '@lobehub/ui';
import { type FieldPath, Form, type FormInstance, useWatch } from '@lobehub/ui/form';
import isEqual from 'fast-deep-equal';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import KeyValueEditor from '@/components/KeyValueEditor';
import MCPStdioCommandInput from '@/components/MCPStdioCommandInput';
import ErrorDetails from '@/features/MCP/MCPInstallProgress/InstallError/ErrorDetails';
import { lambdaClient } from '@/libs/trpc/client';
import { useToolStore } from '@/store/tool';
import { mcpStoreSelectors, pluginSelectors } from '@/store/tool/selectors';
import { type McpConnectionParams, type MCPErrorInfoMetadata } from '@/types/plugins';

import ArgsInput from './ArgsInput';
import BoundDeviceSelect from './BoundDeviceSelect';
import CollapsibleSection from './CollapsibleSection';
import { getMcpManifestSummary } from './mcpManifestSummary';
import MCPTypeSelect from './MCPTypeSelect';
import QuickImportSection from './QuickImportSection';
import { hasAdvancedValue, useAdvancedSectionExpanded } from './useAdvancedSection';

interface MCPManifestFormProps {
  /**
   * Expose the OAuth auth type. Only the custom-connector entry sets this — the
   * OAuth flow is backed by the connector subsystem, so it must NOT show up for
   * the plain custom-plugin DevModal callers (editing plugins, agent tools, …).
   */
  /**
   * Let a server that runs on the user's device be bound to one device. Only
   * the custom-connector entry sets this: the binding is stored on the
   * connector (`metadata.boundDeviceId`), which plain custom plugins don't have.
   */
  enableDeviceBinding?: boolean;
  enableOAuth?: boolean;
  form: FormInstance<LobeToolCustomPlugin>;
  isEditMode?: boolean;
  /** What saving the OAuth settings will do to the connected accounts. */
  oauthNotice?: OAuthNotice;
  /**
   * Run the connector OAuth authorize flow. Called instead of the token-less
   * manifest test when the OAuth auth type is selected (testing an OAuth server
   * without authorizing first only ever 401s). Omitted while saving would not
   * authorize (an edit that keeps the connected accounts), which hides the
   * button: there is nothing to authorize or test.
   */
  onAuthorizeOAuth?: () => void;
  /**
   * The edited connector is private to its creator, so its device binding may
   * also name their own private devices (see `bindableMcpDeviceGroups`).
   */
  privateConnector?: boolean;
}

export interface OAuthNotice {
  text: string;
  /** `warning` when saving removes accounts; `info` when it keeps them. */
  type: 'info' | 'warning';
}

const HTTP_URL_KEY = 'customParams.mcp.url';
const CONNECT_VIA = 'customParams.mcp.connectVia';
const BOUND_DEVICE = 'customParams.mcp.boundDeviceId';
const STDIO_COMMAND = 'customParams.mcp.command';
const STDIO_ARGS = 'customParams.mcp.args';
const STDIO_ENV = 'customParams.mcp.env';
const MCP_TYPE = 'customParams.mcp.type';
const NAME_TYPE = 'customParams.name';
const DESC_TYPE = 'customParams.description';
// Authentication-related constants
const AUTH_TYPE = 'customParams.mcp.auth.type';
const AUTH_TOKEN = 'customParams.mcp.auth.token';
const AUTH_CLIENT_ID = 'customParams.mcp.auth.clientId';
const AUTH_CLIENT_SECRET = 'customParams.mcp.auth.clientSecret';
// Headers-related constants
const HEADERS = 'customParams.mcp.headers';

/** Unset reads as `auto`, the behavior a server without the choice always had. */
const ConnectViaRadio = ({
  onChange,
  options,
  value,
}: {
  onChange?: (value: McpConnectVia) => void;
  options: { label: string; value: McpConnectVia }[];
  value?: McpConnectVia;
}) => (
  <RadioGroup
    options={options}
    style={{ width: '100%' }}
    value={value ?? 'auto'}
    onChange={(next) => onChange?.(next as McpConnectVia)}
  />
);

const MCPManifestForm = ({
  form,
  isEditMode,
  enableDeviceBinding,
  enableOAuth,
  onAuthorizeOAuth,
  oauthNotice,
  privateConnector,
}: MCPManifestFormProps) => {
  const { t, i18n } = useTranslation('plugin');
  const mcpType = useWatch(form, MCP_TYPE);
  const authType = useWatch(form, AUTH_TYPE);
  const connectVia = useWatch(form, CONNECT_VIA);
  const httpUrl = useWatch(form, HTTP_URL_KEY);
  // Only a server that runs on the user's device can be bound to one
  const showDeviceBinding =
    enableDeviceBinding &&
    (mcpType === 'stdio' ||
      (mcpType === 'http' && isDeviceOnlyMcpEndpoint({ connectVia, type: 'http', url: httpUrl })));
  // For OAuth servers there is no token to test with — "testing" the connection
  // means running the authorize flow instead.
  const isOAuth = enableOAuth && mcpType === 'http' && authType === 'oauth2';

  const clientId = useWatch(form, AUTH_CLIENT_ID);
  const clientSecret = useWatch(form, AUTH_CLIENT_SECRET);
  const headers = useWatch(form, HEADERS);
  const [advancedExpanded, setAdvancedExpanded] = useAdvancedSectionExpanded(
    hasAdvancedValue({ clientId, clientSecret, connectVia, headers, isOAuth }),
  );

  // The redirect URI the server will use at authorize time (APP_URL-based), shown
  // so the user registers a matching URI on their OAuth app. Fetched lazily once
  // the OAuth auth type is in play.
  const [redirectUri, setRedirectUri] = useState('');
  useEffect(() => {
    if (!enableOAuth || authType !== 'oauth2' || redirectUri) return;
    lambdaClient.connector.getRedirectUri
      .query()
      .then((r) => setRedirectUri(r.redirectUri))
      .catch(() => {
        if (typeof window !== 'undefined') {
          setRedirectUri(`${window.location.origin}/oauth/connector/callback`);
        }
      });
  }, [enableOAuth, authType, redirectUri]);

  const pluginIds = useToolStore(pluginSelectors.storeAndInstallPluginsIdList);
  const [isTesting, setIsTesting] = useState(false);
  const testMcpConnection = useToolStore((s) => s.testMcpConnection);

  // Use identifier to track test state (if present in the form)
  const watchedIdentifier = useWatch(form, 'identifier');
  const identifier = watchedIdentifier || 'temp-test-id';
  const testState = useToolStore(mcpStoreSelectors.getMCPConnectionTestState(identifier), isEqual);

  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [errorMetadata, setErrorMetadata] = useState<MCPErrorInfoMetadata | null>(null);
  // What the last successful test found ("12 tools"), kept with the
  // connection it tested: once that changes it no longer vouches for it.
  const stdioCommand = useWatch(form, STDIO_COMMAND);
  const connectionKey = JSON.stringify([mcpType, httpUrl, stdioCommand, authType]);
  const [testResult, setTestResult] = useState<{ key: string; summary: string } | null>(null);
  const testSummary = testResult?.key === connectionKey ? testResult.summary : null;

  const handleTestConnection = async () => {
    setIsTesting(true);
    setConnectionError(null);
    setErrorMetadata(null);
    setTestResult(null);

    // Manually trigger validation for fields needed for the test
    const fieldsToValidate: FieldPath<LobeToolCustomPlugin>[] =
      mcpType === 'http' ? [HTTP_URL_KEY] : [STDIO_COMMAND, STDIO_ARGS];

    // For HTTP type, also validate authentication fields
    if (mcpType === 'http') {
      fieldsToValidate.push(AUTH_TYPE);
      const currentAuthType = form.getValue(AUTH_TYPE);
      if (currentAuthType === 'bearer') {
        fieldsToValidate.push(AUTH_TOKEN);
      }
    }

    const { valid } = await form.validate(fieldsToValidate);

    if (!valid) {
      setIsTesting(false);
      return;
    }

    try {
      const values = form.getValues();
      const id = values.identifier;
      const mcp = values.customParams?.mcp;
      const description = values.customParams?.description;
      const avatar = values.customParams?.avatar;

      // Use mcpStore's testMcpConnection method
      const result = await testMcpConnection({
        connection: mcp as McpConnectionParams['connection'],
        identifier: id,
        metadata: { avatar, description },
      });

      if (result.success && result.manifest) {
        // Optionally update form if manifest ID differs or to store the fetched manifest
        // Be careful about overwriting user input if not desired
        form.setValues({ manifest: result.manifest });
        setTestResult({
          key: connectionKey,
          summary: getMcpManifestSummary(result.manifest, t, i18n.resolvedLanguage),
        });
        setConnectionError(null); // Clear local error state
        setErrorMetadata(null);
      } else if (result.error) {
        // Store has already handled the error state; optionally show additional user-friendly messages here
        const errorMessage = t('error.testConnectionFailed', {
          error: result.error,
        });
        setConnectionError(errorMessage);

        // Build error metadata for detailed display
        if (result.errorLog || mcpType === 'stdio') {
          setErrorMetadata({
            errorLog: result.errorLog,
            params:
              mcpType === 'stdio'
                ? {
                    args: mcp?.args,
                    command: mcp?.command,
                    type: 'stdio',
                  }
                : undefined,
            timestamp: Date.now(),
          });
        }
      }
    } catch (error) {
      // Handle unexpected errors
      const err = error as Error;
      const errorMessage = t('error.testConnectionFailed', {
        error: err.message || t('unknownError'),
      });
      setConnectionError(errorMessage);
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <>
      <QuickImportSection
        form={form}
        isEditMode={isEditMode}
        onClearConnectionError={() => {
          setConnectionError(null);
          setErrorMetadata(null);
        }}
      />
      <Form form={form} layout={'vertical'}>
        <Flexbox>
          <Form.Field required label={t('dev.mcp.type.title')} name={MCP_TYPE}>
            <MCPTypeSelect />
          </Form.Field>
          <Form.Field
            desc={t('dev.mcp.name.desc')}
            label={t('dev.mcp.name.label')}
            name={NAME_TYPE}
            tag={'name'}
          >
            <Input
              maxLength={255}
              placeholder={watchedIdentifier || t('dev.mcp.name.placeholder')}
            />
          </Form.Field>
          <Form.Field
            desc={t(isEditMode ? 'dev.mcp.id.immutableDesc' : 'dev.mcp.id.desc')}
            label={t('dev.mcp.id.label')}
            name={'identifier'}
            required={!isEditMode ? t('dev.mcp.identifier.required') : undefined}
            tag={'identifier'}
            validate={(value?: string) => {
              if (isEditMode || !value) return;
              if (!/^[\w-]+$/.test(value)) return t('dev.mcp.identifier.invalid');
              if (pluginIds.includes(value)) return t('dev.meta.identifier.errorDuplicate');
            }}
          >
            <Input disabled={isEditMode} placeholder={t('dev.mcp.identifier.placeholder')} />
          </Form.Field>
          {mcpType === 'http' && (
            <>
              <Form.Field
                desc={t('dev.mcp.url.desc')}
                label={t('dev.mcp.url.label')}
                name={HTTP_URL_KEY}
                required={t('dev.mcp.url.required')}
                tag={'url'}
                validate={(value?: string) => {
                  if (!value) return;
                  try {
                    new URL(value);
                  } catch {
                    return t('dev.mcp.url.invalid');
                  }
                }}
              >
                <Input placeholder="https://mcp.higress.ai/mcp-github/xxxxx" />
              </Form.Field>
              <Form.Field
                desc={t('dev.mcp.auth.desc')}
                label={t('dev.mcp.auth.label')}
                name={AUTH_TYPE}
              >
                <RadioGroup
                  style={{ width: '100%' }}
                  options={[
                    {
                      label: t('dev.mcp.auth.none'),
                      value: 'none',
                    },
                    {
                      label: t('dev.mcp.auth.bear'),
                      value: 'bearer',
                    },
                    ...(enableOAuth
                      ? [
                          {
                            label: t('dev.mcp.auth.oauth'),
                            value: 'oauth2',
                          },
                        ]
                      : []),
                  ]}
                />
              </Form.Field>
              {authType === 'bearer' && (
                <Form.Field
                  desc={t('dev.mcp.auth.token.desc')}
                  label={t('dev.mcp.auth.token.label')}
                  name={AUTH_TOKEN}
                  required={t('dev.mcp.auth.token.required')}
                >
                  <InputPassword
                    autoComplete="new-password"
                    placeholder={t('dev.mcp.auth.token.placeholder')}
                  />
                </Form.Field>
              )}
              <CollapsibleSection
                expanded={advancedExpanded}
                title={t('dev.mcp.advanced.title')}
                onExpandedChange={setAdvancedExpanded}
              >
                <Form.Field
                  label={t('dev.mcp.connectVia.label')}
                  name={CONNECT_VIA}
                  desc={
                    connectVia === 'device'
                      ? t('dev.mcp.connectVia.deviceDesc')
                      : t('dev.mcp.connectVia.autoDesc')
                  }
                >
                  <ConnectViaRadio
                    options={[
                      { label: t('dev.mcp.connectVia.auto'), value: 'auto' },
                      { label: t('dev.mcp.connectVia.device'), value: 'device' },
                    ]}
                  />
                </Form.Field>
                {enableOAuth && authType === 'oauth2' && (
                  <>
                    <Form.Field
                      desc={t('dev.mcp.auth.oauth.clientId.desc')}
                      label={t('dev.mcp.auth.oauth.clientId.label')}
                      name={AUTH_CLIENT_ID}
                    >
                      <Input placeholder={t('dev.mcp.auth.oauth.clientId.placeholder')} />
                    </Form.Field>
                    <Form.Field
                      desc={t('dev.mcp.auth.oauth.clientSecret.desc')}
                      label={t('dev.mcp.auth.oauth.clientSecret.label')}
                      name={AUTH_CLIENT_SECRET}
                    >
                      <InputPassword
                        autoComplete="new-password"
                        placeholder={t('dev.mcp.auth.oauth.clientSecret.placeholder')}
                      />
                    </Form.Field>
                    <div
                      style={{
                        color: 'var(--lobe-colors-textDescription)',
                        fontSize: 12,
                        marginBottom: 8,
                      }}
                    >
                      {t('dev.mcp.auth.oauth.redirectHint')}
                      <br />
                      <code style={{ wordBreak: 'break-all' }}>{redirectUri}</code>
                    </div>
                  </>
                )}
                <Form.Field
                  desc={t('dev.mcp.headers.desc')}
                  label={t('dev.mcp.headers.label')}
                  name={HEADERS}
                >
                  <KeyValueEditor addButtonText={t('dev.mcp.headers.add')} />
                </Form.Field>
              </CollapsibleSection>
            </>
          )}
          {mcpType === 'stdio' && (
            <>
              <Form.Field
                desc={t('dev.mcp.command.desc')}
                label={t('dev.mcp.command.label')}
                name={STDIO_COMMAND}
                required={t('dev.mcp.command.required')}
                tag={'command'}
              >
                <MCPStdioCommandInput
                  placeholder={t('dev.mcp.command.placeholder')}
                  onParsedArgs={(args) => {
                    const existing = form.getValue(STDIO_ARGS) ?? [];
                    form.setValue(STDIO_ARGS, [...args, ...existing.filter(Boolean)]);
                  }}
                />
              </Form.Field>
              <Form.Field
                desc={t('dev.mcp.args.desc')}
                label={t('dev.mcp.args.label')}
                name={STDIO_ARGS}
                required={t('dev.mcp.args.required')}
                tag={'args'}
              >
                <ArgsInput placeholder={t('dev.mcp.args.placeholder')} />
              </Form.Field>
              <Form.Field
                extra={t('dev.mcp.env.desc')}
                label={t('dev.mcp.env.label')}
                name={STDIO_ENV}
                tag={'env'}
              >
                <KeyValueEditor
                  addButtonText={t('dev.mcp.env.add')}
                  keyPlaceholder="VARIABLE_NAME"
                />
              </Form.Field>
            </>
          )}
          {showDeviceBinding && (
            <Form.Field
              desc={t('dev.mcp.boundDevice.desc')}
              label={t('dev.mcp.boundDevice.label')}
              name={BOUND_DEVICE}
            >
              <BoundDeviceSelect privateConnector={privateConnector} />
            </Form.Field>
          )}
          {isOAuth &&
            oauthNotice &&
            (oauthNotice.type === 'warning' ? (
              <Alert showIcon title={oauthNotice.text} type={'warning'} />
            ) : (
              <Text fontSize={12} type={'secondary'}>
                {oauthNotice.text}
              </Text>
            ))}
          {(!isOAuth || onAuthorizeOAuth) && (
            <Form.Field label={t('dev.mcp.testConnectionTip')} layout={'horizontal'}>
              <Flexbox horizontal align={'center'} gap={8} justify={'flex-end'}>
                <Button
                  loading={isTesting}
                  variant={!!mcpType ? 'primary' : 'outline'}
                  onClick={isOAuth ? onAuthorizeOAuth : handleTestConnection}
                >
                  {isOAuth ? t('dev.mcp.auth.oauth.authorize') : t('dev.mcp.testConnection')}
                </Button>
              </Flexbox>
            </Form.Field>
          )}
          {testSummary && !connectionError && !testState.error && (
            <Alert
              showIcon
              title={t('dev.mcp.testSuccess', { summary: testSummary })}
              type="success"
            />
          )}
          {(connectionError || testState.error) && (
            <Alert
              closable
              showIcon
              extra={errorMetadata ? <ErrorDetails errorInfo={errorMetadata} /> : undefined}
              title={connectionError || testState.error}
              type="error"
              onClose={() => {
                setConnectionError(null);
                setErrorMetadata(null);
              }}
            />
          )}
          <Divider style={{ marginBlock: 24 }} />
          <Form.Field
            desc={t('dev.mcp.desc.desc')}
            label={t('dev.mcp.desc.label')}
            name={DESC_TYPE}
            tag={'description'}
          >
            <Input placeholder={t('dev.mcp.desc.placeholder')} />
          </Form.Field>
          <Form.Field label={t('dev.mcp.avatar.label')} name={'customParams.avatar'} tag={'avatar'}>
            <Input placeholder={'https://plugin-avatar.com'} />
          </Form.Field>
        </Flexbox>
      </Form>
    </>
  );
};

export default MCPManifestForm;
