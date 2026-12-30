'use client';

import { Button, createModal, Flexbox, Select, Text, TextArea, useModalContext } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceMembers } from '@/business/client/hooks/useWorkspaceMembers';
import InlineErrorText from '@/components/InlineErrorText';
import UserAvatar from '@/components/UserAvatar';
import { deviceService } from '@/services/device';
import { densityTokens } from '@/styles/density.stylex';
import { getWorkspaceMemberName } from '@/utils/workspaceMemberName';

import {
  EXEC_GRANT_DURATIONS,
  type ExecGrantDuration,
  expiresAtFor,
  grantableMembers,
} from './grantableMembers';
import { refreshExecGrants } from './useExecGrants';

const NOTE_MAX_LENGTH = 500;

export const DURATION_LABEL_KEY: Record<string, string> = {
  '1': 'devices.execGrants.modal.durations.hour1',
  '24': 'devices.execGrants.modal.durations.day1',
  '168': 'devices.execGrants.modal.durations.day7',
  '720': 'devices.execGrants.modal.durations.day30',
  'null': 'devices.execGrants.modal.durations.never',
};

const styles = stylex.create({
  footer: { paddingBlock: densityTokens['--lobe-density-card-padding'], paddingInline: 24 },
});

interface GrantExecContentProps {
  deviceId: string;
  enrollerUserId?: string;
  grantedUserIds: Set<string>;
}

const GrantExecContent = memo<GrantExecContentProps>(
  ({ deviceId, enrollerUserId, grantedUserIds }) => {
    const { t: tSetting } = useTranslation('setting');
    const { close } = useModalContext();
    const members = useWorkspaceMembers();
    const candidates = useMemo(
      () => grantableMembers(members, { enrollerUserId, grantedUserIds }),
      [members, enrollerUserId, grantedUserIds],
    );

    const [granteeId, setGranteeId] = useState<string>();
    const [duration, setDuration] = useState<ExecGrantDuration>(24 * 7);
    const [note, setNote] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string>();

    const memberOptions = candidates.map((member) => {
      const name = getWorkspaceMemberName(member);
      return {
        label: (
          <Flexbox horizontal align={'center'} gap={8}>
            <UserAvatar avatar={member.user?.avatar} name={name} size={20} />
            <Text ellipsis>{name}</Text>
          </Flexbox>
        ),
        value: member.userId,
      };
    });

    const nameById = useMemo(
      () => new Map(candidates.map((member) => [member.userId, getWorkspaceMemberName(member)])),
      [candidates],
    );

    const durationOptions = EXEC_GRANT_DURATIONS.map((hours) => ({
      label: tSetting(DURATION_LABEL_KEY[String(hours)] as any),
      value: hours === null ? 'null' : String(hours),
    }));

    const submit = async () => {
      if (!granteeId) return;
      setSubmitting(true);
      setError(undefined);
      try {
        await deviceService.grantExec({
          deviceId,
          expiresAt: expiresAtFor(duration),
          granteeId,
          note: note.trim() || undefined,
        });
        await refreshExecGrants(deviceId);
        close();
      } catch (cause) {
        setError((cause as Error).message);
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <Flexbox>
        <Flexbox gap={16} padding={24}>
          <Text fontSize={13} type={'secondary'}>
            {tSetting('devices.execGrants.modal.desc')}
          </Text>

          <Flexbox gap={6}>
            <Text fontSize={13} weight={500}>
              {tSetting('devices.execGrants.modal.member')}
            </Text>
            {candidates.length === 0 ? (
              <Text fontSize={13} type={'secondary'}>
                {tSetting('devices.execGrants.modal.noMembers')}
              </Text>
            ) : (
              <Select
                showSearch
                options={memberOptions}
                placeholder={tSetting('devices.execGrants.modal.memberPlaceholder')}
                style={{ width: '100%' }}
                value={granteeId}
                filterOption={(input, option) =>
                  nameById
                    .get(option.value as string)
                    ?.toLowerCase()
                    .includes(input.toLowerCase()) ?? false
                }
                onChange={(value) => setGranteeId(value as string)}
              />
            )}
          </Flexbox>

          <Flexbox gap={6}>
            <Text fontSize={13} weight={500}>
              {tSetting('devices.execGrants.modal.duration')}
            </Text>
            <Select
              options={durationOptions}
              style={{ width: '100%' }}
              value={duration === null ? 'null' : String(duration)}
              onChange={(value) =>
                setDuration(value === 'null' ? null : (Number(value) as ExecGrantDuration))
              }
            />
          </Flexbox>

          <Flexbox gap={6}>
            <Text fontSize={13} weight={500}>
              {tSetting('devices.execGrants.modal.note')}
            </Text>
            <TextArea
              autoSize={{ maxRows: 4, minRows: 2 }}
              maxLength={NOTE_MAX_LENGTH}
              placeholder={tSetting('devices.execGrants.modal.notePlaceholder')}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Flexbox>
        </Flexbox>

        {error && (
          <Flexbox paddingBlock={'0 12px'} paddingInline={24}>
            <InlineErrorText>{error}</InlineErrorText>
          </Flexbox>
        )}

        <Flexbox horizontal {...stylex.props(styles.footer)} gap={8} justify={'space-between'}>
          <Button disabled={submitting} onClick={close}>
            {tSetting('cancel', { ns: 'common' })}
          </Button>
          <Button
            disabled={!granteeId}
            loading={submitting}
            variant={'primary'}
            onClick={() => void submit()}
          >
            {tSetting('devices.execGrants.modal.submit')}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  },
);

GrantExecContent.displayName = 'GrantExecContent';

export const openGrantExecModal = (props: GrantExecContentProps) =>
  createModal({
    content: <GrantExecContent {...props} />,
    footer: null,
    maskClosable: false,
    styles: { content: { padding: 0 } },
    title: t('devices.execGrants.modal.title', { ns: 'setting' }),
    width: 'min(92vw, 480px)',
  });
