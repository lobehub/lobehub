'use client';

import type { SkillAgentAccess } from '@lobechat/electron-client-ipc';
import {
  LOCAL_SKILL_AGENTS,
  type LocalSkillAgentId,
} from '@lobechat/heterogeneous-agents/localSkillAgents';
import { Flexbox, SearchBar, Switch, Text } from '@lobehub/ui';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';

import LocalAgentIcon from './LocalAgentIcon';
import type { Assistant } from './useAssistants';
import { localAgentName } from './useSkillCenter';

/** More assistants than this are easier to search than to scan. */
const SEARCH_FROM = 9;

interface AccessSwitchesProps {
  agents: SkillAgentAccess[];
  assistantIds: readonly string[];
  /** Mine; nobody can switch another member's. */
  assistants: Assistant[];
  disabled?: boolean;
  /** Before a skill is installed the headings ask where it should go. */
  installing?: boolean;
  onAssistant: (id: string, on: boolean) => unknown;
  onLocalAgent: (id: LocalSkillAgentId, on: boolean) => unknown;
}

interface RowProps {
  checked: boolean;
  desc?: string;
  disabled?: boolean;
  icon: ReactNode;
  name: string;
  onChange: (on: boolean) => unknown;
}

const Row = ({ checked, desc, disabled, icon, name, onChange }: RowProps) => {
  const [saving, setSaving] = useState(false);
  const change = async (on: boolean) => {
    setSaving(true);
    try {
      await onChange(on);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox horizontal align={'center'} gap={10} paddingBlock={6}>
      <Flexbox align={'center'} flex={'none'} width={20}>
        {icon}
      </Flexbox>
      <Flexbox flex={1} style={{ minWidth: 0 }}>
        <Text ellipsis>{name}</Text>
        {desc && (
          <Text ellipsis fontSize={12} type={'secondary'}>
            {desc}
          </Text>
        )}
      </Flexbox>
      <Switch
        aria-label={name}
        checked={checked}
        disabled={disabled}
        loading={saving}
        onChange={(on) => void change(on)}
      />
    </Flexbox>
  );
};

const Section = ({ children, title }: { children: ReactNode; title: string }) => (
  <Flexbox>
    <Text fontSize={12} style={{ paddingBlock: 4 }} type={'secondary'}>
      {title}
    </Text>
    {children}
  </Flexbox>
);

/** Who can use a skill: one switch for each agent on this computer and each assistant. */
const AccessSwitches = ({
  agents,
  assistantIds,
  assistants,
  disabled,
  installing,
  onAssistant,
  onLocalAgent,
}: AccessSwitchesProps) => {
  const { t } = useTranslation('setting');
  const [keyword, setKeyword] = useState('');
  // The ones that have it come first, and stay put while they are switched.
  const [first] = useState(() => new Set(assistantIds));
  const query = keyword.trim().toLowerCase();
  const shown = assistants
    .filter(({ name }) => name.toLowerCase().includes(query))
    .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)));

  return (
    <Flexbox gap={12}>
      {agents.length > 0 && (
        <Section title={t(installing ? 'skillCenter.install.local' : 'skillCenter.agents.local')}>
          {agents.map(({ id, lockedBy, on }) => (
            <Row
              checked={on}
              disabled={disabled || !!lockedBy}
              icon={<LocalAgentIcon id={id} size={ICON_SIZE.lg} />}
              key={id}
              name={localAgentName(id)}
              desc={
                lockedBy
                  ? t('skillCenter.access.reads', { name: localAgentName(lockedBy) })
                  : `~/${LOCAL_SKILL_AGENTS.find((agent) => agent.id === id)?.skillsDir}`
              }
              onChange={(next) => onLocalAgent(id, next)}
            />
          ))}
        </Section>
      )}
      {assistants.length > 0 && (
        <Section
          title={t(installing ? 'skillCenter.install.assistants' : 'skillCenter.agents.assistants')}
        >
          {assistants.length >= SEARCH_FROM && (
            <SearchBar
              allowClear
              placeholder={t('skillCenter.access.search')}
              style={{ marginBlock: 4 }}
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
          )}
          {shown.map(({ avatar, backgroundColor, id, name }) => (
            <Row
              checked={assistantIds.includes(id)}
              disabled={disabled}
              key={id}
              name={name}
              icon={
                <AgentAvatar
                  agentId={id}
                  avatar={avatar}
                  background={backgroundColor}
                  name={name}
                  size={20}
                />
              }
              onChange={(next) => onAssistant(id, next)}
            />
          ))}
        </Section>
      )}
    </Flexbox>
  );
};

AccessSwitches.displayName = 'SkillAccessSwitches';

export default AccessSwitches;
