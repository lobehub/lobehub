import { isDesktop } from '@lobechat/const';
import {
  getMcpFormDefaults,
  getMcpFormOptions,
  parseMcpElicitationUrl,
  validateMcpElicitationResponse,
} from '@lobechat/mcp-elicitation/form';
import { Button, Flexbox, Input, InputNumber, Select, Switch, Text } from '@lobehub/ui';
import type { ElicitRequestParams, ElicitResult } from '@modelcontextprotocol/client';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { electronSystemService } from '@/services/electron/system';

export function McpRequestForm({
  request,
  onResponse,
  disabled,
  nextRequest,
}: {
  disabled: boolean;
  nextRequest?: boolean;
  onResponse: (response: ElicitResult) => Promise<void>;
  request: ElicitRequestParams;
}) {
  const { t } = useTranslation('plugin');
  const fieldPrefixId = useId();
  const [values, setValues] = useState(() => getMcpFormDefaults(request));
  const [error, setError] = useState<'open' | string[]>();
  const [openedUrl, setOpenedUrl] = useState<string>();
  const url = request.mode === 'url' ? parseMcpElicitationUrl(request.url) : undefined;
  const opened = !!url && openedUrl === url.href;
  const openError = error === 'open' || (request.mode === 'url' && !url);
  const accept = async () => {
    if (disabled || (request.mode === 'url' && !opened)) return;
    const response: ElicitResult =
      request.mode === 'url' ? { action: 'accept' } : { action: 'accept', content: values };
    const errors = validateMcpElicitationResponse(request, response);
    if (errors.length) {
      setError(errors);
      return;
    }
    await onResponse(response);
  };
  const open = async () => {
    if (!url || disabled) return;
    setOpenedUrl(undefined);
    setError(undefined);
    try {
      if (isDesktop) await electronSystemService.openExternalLink(url.href);
      else {
        const external = window.open(url.href, '_blank', 'noopener,noreferrer');
        // noopener deliberately returns null in some browsers; completion is
        // confirmed by the user and MCP server, never inferred from this handle.
        external?.blur();
      }
      setOpenedUrl(url.href);
    } catch {
      // The failing URL may contain private authorization parameters.
      setError('open');
    }
  };
  return (
    <Flexbox gap={16}>
      {request.mode !== 'url' && <Text type="secondary">{t('mcpElicitation.formPrivacy')}</Text>}
      <Text style={{ whiteSpace: 'pre-wrap' }}>{request.message}</Text>
      {request.mode === 'url' && url ? (
        <Flexbox gap={8}>
          <Text weight={600}>{url.hostname}</Text>
          <Text style={{ overflowWrap: 'anywhere' }}>{url.href}</Text>
          <Text type="secondary">{t('mcpElicitation.externalPrivacy')}</Text>
          <Button disabled={disabled} onClick={open}>
            {t('mcpElicitation.open')}
          </Button>
          {opened && <Text>{t('mcpElicitation.return')}</Text>}
        </Flexbox>
      ) : (
        request.mode !== 'url' &&
        Object.entries(request.requestedSchema.properties).map(([name, field]) => {
          const options = getMcpFormOptions(field);
          const fieldValue = Object.hasOwn(values, name) ? values[name] : undefined;
          const update = (value: string | number | boolean | string[] | null | undefined) => {
            setError(undefined);
            setValues((previous) => {
              if (value !== null && value !== undefined) return { ...previous, [name]: value };
              return Object.fromEntries(Object.entries(previous).filter(([key]) => key !== name));
            });
          };
          const label = `${field.title ?? name}${request.requestedSchema.required?.includes(name) ? ' *' : ''}`;
          return (
            <Flexbox gap={6} key={name}>
              <Flexbox horizontal align="center" justify="space-between">
                <label htmlFor={`${fieldPrefixId}-${name}`}>{label}</label>
                {!request.requestedSchema.required?.includes(name) &&
                  Object.hasOwn(values, name) && (
                    <Button disabled={disabled} size="small" onClick={() => update(undefined)}>
                      {t('mcpElicitation.omit', { field: field.title ?? name })}
                    </Button>
                  )}
              </Flexbox>
              {field.description && <Text type="secondary">{field.description}</Text>}
              {options ? (
                <Select
                  aria-label={label}
                  disabled={disabled}
                  id={`${fieldPrefixId}-${name}`}
                  mode={field.type === 'array' ? 'multiple' : undefined}
                  options={options}
                  value={fieldValue as string | string[]}
                  onChange={update}
                />
              ) : field.type === 'boolean' ? (
                <Switch
                  aria-label={label}
                  checked={fieldValue === true}
                  disabled={disabled}
                  id={`${fieldPrefixId}-${name}`}
                  onChange={update}
                />
              ) : field.type === 'number' || field.type === 'integer' ? (
                <InputNumber
                  aria-label={label}
                  disabled={disabled}
                  id={`${fieldPrefixId}-${name}`}
                  max={field.maximum}
                  min={field.minimum}
                  step={field.type === 'integer' ? 1 : undefined}
                  value={fieldValue as number | undefined}
                  onChange={update}
                />
              ) : (
                <Input
                  autoComplete="off"
                  disabled={disabled}
                  id={`${fieldPrefixId}-${name}`}
                  value={(fieldValue as string) ?? ''}
                  onChange={(event) => update(event.target.value)}
                />
              )}
            </Flexbox>
          );
        })
      )}
      {(openError || error) && (
        <InlineErrorText detail={Array.isArray(error) ? error.join('\n') : undefined}>
          {t(openError ? 'mcpElicitation.openError' : 'mcpElicitation.checkValues')}
        </InlineErrorText>
      )}
      <Flexbox horizontal gap={8} wrap="wrap">
        <Button
          disabled={disabled || (request.mode === 'url' && !opened)}
          variant="primary"
          onClick={accept}
        >
          {t(
            nextRequest
              ? 'mcpElicitation.next'
              : request.mode === 'url'
                ? 'mcpElicitation.continue'
                : 'mcpElicitation.accept',
          )}
        </Button>
        <Button disabled={disabled} onClick={() => onResponse({ action: 'decline' })}>
          {t('mcpElicitation.decline')}
        </Button>
        <Button disabled={disabled} onClick={() => onResponse({ action: 'cancel' })}>
          {t('mcpElicitation.cancel')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
}
