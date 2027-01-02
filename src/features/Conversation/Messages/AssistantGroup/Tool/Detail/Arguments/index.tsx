import { ActionIcon, cssVar, Flexbox, Highlighter, Text, textStyles } from '@lobehub/ui';
import { WrapText } from 'lucide-react';
import { parse } from 'partial-json';
import type { ReactNode } from 'react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DescriptionItem } from '@/components/Descriptions';
import Descriptions from '@/components/Descriptions';
import { useYamlArguments } from '@/hooks/useYamlArguments';
import { shinyTextStyles } from '@/styles';
import { sx } from '@/styles/sx';

import type { ConnectorAccountScope } from '../useConnectorAccountNames';
import { useConnectorAccountNames } from '../useConnectorAccountNames';

const formatValue = (value: any): string => {
  if (Array.isArray(value)) {
    return value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : v)).join(', ');
  }

  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
      .join(', ');
  }
  return String(value);
};

export interface ArgumentsProps extends ConnectorAccountScope {
  actions?: ReactNode;
  arguments?: string;
  loading?: boolean;
}

const Arguments = memo<ArgumentsProps>(
  ({ arguments: args = '', loading, actions, identifier, messageId }) => {
    const { t } = useTranslation('plugin');
    const [wrap, setWrap] = useState(false);

    const displayArgs = useMemo(() => {
      try {
        const obj = parse(args);
        if (Object.keys(obj).length === 0) return {};
        return obj;
      } catch {
        return args;
      }
    }, [args]);

    const yaml = useYamlArguments(args);
    // A multi-account connector's `link_id` is an opaque id; show whose account
    // the call uses, as named in the connector's Accounts.
    const accountNames = useConnectorAccountNames(displayArgs, { identifier, messageId });

    let contentNode;

    if (typeof displayArgs === 'string') {
      contentNode = !!yaml && (
        <Highlighter language={'yaml'} showLanguage={false} wrap={wrap}>
          {yaml}
        </Highlighter>
      );
    } else if (Object.keys(displayArgs).length === 0) {
      contentNode = null;
    } else {
      const items: DescriptionItem[] = Object.entries(displayArgs).map(([key, value]) => ({
        copyable: true,
        key,
        label: key,
        value: accountNames[key] ?? formatValue(value),
      }));

      contentNode = (
        <Flexbox paddingBlock={'0 8px'} paddingInline={12}>
          <Descriptions
            revealCopyOnHover
            bordered={false}
            items={items}
            labelWidth={140}
            maxItemWidth={'100%'}
            wrap={wrap}
            classNames={{
              label: loading
                ? sx(shinyTextStyles.shinyText, textStyles.shiny).className
                : undefined,
            }}
            styles={{
              label: loading
                ? { color: `color-mix(in srgb, ${cssVar.colorText} 33%, transparent)` }
                : {},
            }}
          />
        </Flexbox>
      );
    }

    return (
      <>
        <Flexbox
          horizontal
          align={'center'}
          gap={4}
          justify={'space-between'}
          paddingBlock={4}
          paddingInline={12}
        >
          <Text fontSize={12} style={{ color: cssVar.colorTextTertiary }}>
            {t('arguments.title')}
          </Text>
          <Flexbox horizontal gap={4}>
            <ActionIcon
              active={wrap}
              icon={WrapText}
              size={'small'}
              title={t(
                wrap
                  ? 'workingPanel.review.wordWrap.disable'
                  : 'workingPanel.review.wordWrap.enable',
                { ns: 'chat' },
              )}
              onClick={() => setWrap((value) => !value)}
            />
            {actions}
          </Flexbox>
        </Flexbox>
        {contentNode}
      </>
    );
  },
);

export default Arguments;
