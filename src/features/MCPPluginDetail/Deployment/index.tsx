import SiApple from '@icons-pack/react-simple-icons/icons/SiApple';
import SiLinux from '@icons-pack/react-simple-icons/icons/SiLinux';
import { Microsoft } from '@lobehub/icons';
import {
  Accordion,
  ActionIcon,
  Block,
  Divider,
  Empty,
  Flexbox,
  Icon,
  Popover,
  Snippet,
  Steps,
  Tag,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { startCase } from 'es-toolkit/compat';
import {
  CheckIcon,
  CloudIcon,
  CodeIcon,
  DownloadIcon,
  MinusIcon,
  Package,
  TerminalIcon,
} from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import Descriptions from '@/components/Descriptions';
import InlineTable from '@/components/InlineTable';
import { ICON_SIZE } from '@/const/iconSize';
import Title from '@/routes/(main)/community/features/Title';
import { markdownToTxt } from '@/utils/markdownToTxt';

import InstallationIcon from '../../../components/MCPDepsIcon';
import CollapseDesc from '../CollapseDesc';
import CollapseLayout from '../CollapseLayout';
import { useDetailContext } from '../DetailProvider';
import Platform from './Platform';

const styles = stylex.create({ code: { fontFamily: cssVar.fontFamilyCode } });

const Deployment = memo<{ mobile?: boolean }>(({ mobile }) => {
  const { t } = useTranslation(['discover', 'plugin']);
  const { deploymentOptions = [], identifier } = useDetailContext();
  const [activeKey, setActiveKey] = useState<string[]>(['0']);

  if (!deploymentOptions)
    return (
      <Block variant="outlined">
        <Empty
          description={t('plugin:mcpEmpty.deployment')}
          descriptionProps={{ fontSize: 14 }}
          icon={Package}
          style={{ maxWidth: 400 }}
        />
      </Block>
    );

  const getConnectionTypeIcon = (type: string) => {
    switch (type.toLowerCase()) {
      case 'stdio': {
        return <Icon icon={TerminalIcon} />;
      }
      default: {
        return <Icon icon={CloudIcon} />;
      }
    }
  };

  const getPlatformIcon = (type: string) => {
    switch (type.toLowerCase()) {
      case 'macos': {
        return <SiApple color={cssVar.colorTextDescription} size={ICON_SIZE.xs} />;
      }
      case 'windows': {
        return <Microsoft color={cssVar.colorTextDescription} size={ICON_SIZE.xs} />;
      }
      case 'linux_debian': {
        return <SiLinux color={cssVar.colorTextDescription} size={ICON_SIZE.xs} />;
      }
      case 'manual': {
        return <CodeIcon color={cssVar.colorTextDescription} size={ICON_SIZE.xs} />;
      }
      default: {
        return <CodeIcon color={cssVar.colorTextDescription} size={ICON_SIZE.xs} />;
      }
    }
  };

  return (
    <Accordion
      gap={24}
      indicatorPlacement={'end'}
      styles={{ content: { padding: '12px 16px' } }}
      value={activeKey}
      variant={'outlined'}
      items={deploymentOptions.map((item, index) => {
        let properties: {
          description?: string;
          name: string;
          required?: boolean;
          type: string;
        }[] = [];
        if (item.connection?.configSchema?.properties) {
          properties = Object.entries(item.connection.configSchema.properties).map(
            ([key, value]: any) => {
              const required = item.connection.configSchema?.required?.includes(key);
              return {
                name: key,
                required,
                ...value,
              };
            },
          );
        }
        const setupSteps = item?.installationDetails?.setupSteps || [];
        const installCommand = [item.connection.command, item.connection.args?.join(' ')].join(' ');
        const showSystemDependencies =
          item?.systemDependencies && item.systemDependencies.length > 0;
        return {
          key: String(index),
          title: (
            <Flexbox>
              <Title
                icon={<InstallationIcon size={ICON_SIZE.lg} type={item.installationMethod} />}
                id={`deployment-${index}`}
                tag={
                  <>
                    <Tag icon={getConnectionTypeIcon(item.connection.type)}>
                      {item.connection.type}
                    </Tag>
                    {item.isRecommended && (
                      <Tag color="success">{t('mcp.details.deployment.recommended')}</Tag>
                    )}
                  </>
                }
              >
                {t('mcp.details.deployment.installation', {
                  method: startCase(item.installationMethod),
                })}
              </Title>
              {
                <CollapseDesc hide={activeKey.includes(String(index))}>
                  {item.description && markdownToTxt(item.description)}
                </CollapseDesc>
              }
            </Flexbox>
          ),
          children: (
            <CollapseLayout
              items={[
                {
                  children: (
                    <Platform
                      connection={item.connection}
                      identifier={identifier}
                      mobile={mobile}
                    />
                  ),
                  key: 'platform',
                },
                {
                  children: (
                    <>
                      <p style={{ margin: 0 }}>{item.description}</p>
                      {setupSteps && setupSteps.length > 0 && (
                        <Steps
                          orientation="vertical"
                          style={{ marginTop: 12 }}
                          variant="dot"
                          items={setupSteps.map((i) => ({
                            title: <p style={{ color: cssVar.colorText }}>{i}</p>,
                          }))}
                        />
                      )}
                      {item.connection.command && (
                        <Snippet language={'shell'} prefix={'$'}>
                          {installCommand}
                        </Snippet>
                      )}
                    </>
                  ),
                  key: 'guide',
                  title: t('mcp.details.deployment.guide'),
                },
                item.connection.configSchema && {
                  children: (
                    <InlineTable
                      dataSource={properties}
                      pagination={false}
                      rowKey={'name'}
                      columns={[
                        {
                          dataIndex: 'name',
                          render: (_, record) => (
                            <span
                              className={stylex.props(styles.code).className}
                              style={{
                                color: cssVar.gold,
                              }}
                            >
                              {record.name}
                            </span>
                          ),
                          title: t('mcp.details.deployment.table.name'),
                        },
                        {
                          dataIndex: 'type',
                          render: (_, record) => (
                            <Tag className={stylex.props(styles.code).className}>{record.type}</Tag>
                          ),
                          title: t('mcp.details.deployment.table.type'),
                        },
                        {
                          dataIndex: 'required',
                          render: (_, record) => (
                            <Icon
                              icon={record.required ? CheckIcon : MinusIcon}
                              color={
                                record.required ? cssVar.colorSuccess : cssVar.colorTextDescription
                              }
                            />
                          ),
                          title: t('mcp.details.deployment.table.required'),
                        },
                        {
                          dataIndex: 'description',
                          title: t('mcp.details.deployment.table.description'),
                        },
                      ]}
                    />
                  ),
                  key: 'env',
                  title: t('mcp.details.deployment.env'),
                },
                showSystemDependencies && {
                  children: (
                    <Descriptions
                      bordered
                      items={(item.systemDependencies || []).map((dep, i) => {
                        return {
                          icon: <InstallationIcon size={ICON_SIZE.sm} type={dep.name} />,
                          key: `system-dependency-${i}`,
                          label: dep.name,
                          value: (
                            <Flexbox horizontal align="center" gap={8}>
                              <span
                                style={{
                                  fontFamily: cssVar.fontFamilyCode,
                                  fontSize: 12,
                                }}
                              >
                                {dep.requiredVersion || 'installed'}
                              </span>
                              {dep.installInstructions && (
                                <Popover
                                  trigger="hover"
                                  content={
                                    <Flexbox gap={8}>
                                      <Descriptions
                                        rows={1}
                                        items={Object.entries(dep.installInstructions).map(
                                          ([system, code]) => ({
                                            copyable: true,
                                            icon: getPlatformIcon(system),
                                            key: system,
                                            label: (
                                              <span style={{ fontSize: 13, fontWeight: 500 }}>
                                                {system.toUpperCase()}
                                              </span>
                                            ),
                                            style: {
                                              fontFamily: cssVar.fontFamilyCode,
                                              fontSize: 12,
                                            },
                                            value: code,
                                          }),
                                        )}
                                      />
                                      {dep.checkCommand && (
                                        <>
                                          <Divider />
                                          <Descriptions
                                            rows={1}
                                            items={[
                                              {
                                                copyable: true,
                                                key: 'check',
                                                label: t('mcp.details.deployment.checkCommand'),
                                                style: {
                                                  fontFamily: cssVar.fontFamilyCode,
                                                  fontSize: 12,
                                                },
                                                value: dep.checkCommand,
                                              },
                                            ]}
                                          />
                                        </>
                                      )}
                                    </Flexbox>
                                  }
                                >
                                  <ActionIcon
                                    color={cssVar.colorTextDescription}
                                    icon={DownloadIcon}
                                    size={'small'}
                                  />
                                </Popover>
                              )}
                            </Flexbox>
                          ),
                        };
                      })}
                    />
                  ),
                  key: 'commandLine',
                  title: t('mcp.details.deployment.commandLine'),
                },
              ].filter(Boolean)}
            />
          ),
        };
      })}
      onValueChange={(keys) => setActiveKey?.(keys)}
    />
  );
});

export default Deployment;
