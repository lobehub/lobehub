'use client';

import type { AgentModelSelectionPolicy, AgentTopicSharePolicy } from '@lobechat/types';
import { Alert, Button, createStaticStyles, Empty, Icon } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import {
  Bot,
  FolderLock,
  InfoIcon,
  LockIcon,
  MonitorSmartphone,
  Share2,
  UserRoundPlus,
  UsersIcon,
} from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupTransferToMemberAction } from '@/business/client/hooks/useAgentGroupTransferToMemberAction';
import AsyncError from '@/components/AsyncError';
import { FORM_STYLE } from '@/const/layoutTokens';
import PolicySelect, { type PolicyOption } from '@/features/ResourcePermission/PolicySelect';
import { getSelectionPolicyLabelKeys } from '@/features/ResourcePermission/selectionPolicyLabels';
import { useAccessLevelOptions } from '@/features/ResourcePermission/useAccessLevelOptions';
import { useWorkingDirectoryPolicyOptions } from '@/features/ResourcePermission/useWorkingDirectoryPolicyOptions';

import { resolveGroupPermissionSections } from './permissionSections';
import { useGroupPermission } from './useGroupPermission';

const styles = createStaticStyles(({ css }) => ({
  // Same one-line-icon alignment the Agent Permission form uses: FormTitle
  // centres the avatar against title+description, which drops a single-line
  // icon below the label it belongs to.
  rowIcon: css`
    display: flex;
    align-items: center;
    align-self: flex-start;
    height: 1em;
  `,
}));

interface PermissionFormProps {
  groupId: string;
}

const PermissionForm = memo<PermissionFormProps>(({ groupId }) => {
  const { t } = useTranslation(['setting', 'agent']);
  const {
    accessError,
    accessLevel,
    accessLoading,
    canEditConfig,
    canEditPolicies,
    canFixExecutionTarget,
    canManageAccess,
    executionTargetPolicy,
    hasSupervisor,
    isPrivate,
    isWorkspaceGroup,
    modelPolicy,
    retryAccess,
    setAccessLevel,
    setExecutionTargetPolicy,
    setModelPolicy,
    setTopicSharePolicy,
    setWorkingDirectoryPolicy,
    topicSharePolicy,
    workingDirectoryFixBlocker,
    workingDirectoryPolicy,
  } = useGroupPermission(groupId);
  const form = useForm();
  // Handing the group to another member used to sit in the sidebar row menu;
  // null when the viewer may not start it (or the deployment has no such flow).
  const openTransfer = useAgentGroupTransferToMemberAction(groupId);

  const accessOptions = useAccessLevelOptions({ accessLevel, isPrivate });

  // Same authority as the Agent page: these write the supervisor agent's
  // policy keys, which the server accepts only from its creator or the
  // workspace owner and silently drops from anyone else's save.
  const policiesDisabled = !canEditConfig || !canEditPolicies;
  const labelKeys = getSelectionPolicyLabelKeys(isPrivate);
  const sections = resolveGroupPermissionSections({
    accessError,
    canManageAccess,
    hasSupervisor,
    isPrivate,
    isWorkspaceGroup,
  });

  // Deliberately not a `member`/`fixed` pair like the rows below: sharing is a
  // capability, not a setting members switch, so the labels name who may do it.
  const topicSharePolicyOptions = useMemo(
    (): PolicyOption<AgentTopicSharePolicy>[] => [
      {
        desc: t('permission.page.groupTopicSharePolicyMemberDesc'),
        icon: UsersIcon,
        label: t('settingAgent.topicSharePolicy.membersCanShare'),
        value: 'member',
      },
      {
        desc: t('permission.page.groupTopicSharePolicyRestrictedDesc'),
        icon: LockIcon,
        label: t('settingAgent.topicSharePolicy.membersCannotShare'),
        value: 'restricted',
      },
    ],
    [t],
  );

  const modelPolicyOptions = useMemo(
    (): PolicyOption<AgentModelSelectionPolicy>[] => [
      {
        desc: t('permission.page.groupModelPolicyMemberDesc'),
        icon: UsersIcon,
        label: t(labelKeys.member),
        value: 'member',
      },
      {
        desc: t('permission.page.groupModelPolicyFixedDesc'),
        icon: LockIcon,
        label: t(labelKeys.fixed),
        value: 'fixed',
      },
    ],
    [labelKeys, t],
  );

  const executionPolicyOptions = useMemo(
    (): PolicyOption<AgentModelSelectionPolicy>[] => [
      {
        desc: t('permission.page.groupDevicePolicyMemberDesc'),
        icon: UsersIcon,
        label: t(labelKeys.member),
        value: 'member',
      },
      // Nothing to pin to yet — say so where the choice is made rather than
      // letting the click fail silently.
      canFixExecutionTarget
        ? {
            desc: t('permission.page.groupDevicePolicyFixedDesc'),
            icon: LockIcon,
            label: t(labelKeys.fixed),
            value: 'fixed',
          }
        : {
            desc: t('permission.page.groupDevicePolicyUnset'),
            disabled: true,
            icon: LockIcon,
            label: t(labelKeys.fixed),
            value: 'fixed',
          },
    ],
    [canFixExecutionTarget, labelKeys, t],
  );

  const workingDirectoryPolicyOptions = useWorkingDirectoryPolicyOptions({
    blocker: workingDirectoryFixBlocker,
    isPrivate,
  });

  if (sections.showPersonalEmpty) {
    return (
      <Empty
        description={t('permission.page.groupPersonalDesc')}
        icon={LockIcon}
        title={t('permission.page.groupPersonalTitle')}
        type={'page'}
      />
    );
  }

  const memberGroup: FormGroupItem | undefined = sections.showAccessCard
    ? {
        children: [
          {
            avatar: (
              <span className={styles.rowIcon}>
                <Icon icon={UsersIcon} />
              </span>
            ),
            children: (
              <PolicySelect
                // Not disabled while the write is in flight: the level updates
                // optimistically and a failure rolls back with a toast, so
                // greying the control out only adds a visible dead beat — the
                // policies next to it behave the same way.
                disabled={!canManageAccess}
                loading={accessLoading}
                options={accessOptions}
                value={accessLevel}
                onChange={setAccessLevel}
              />
            ),
            desc: t(sections.accessDescKey),
            label: t('permission.page.accessLevelLabel'),
          },
          // Group topics are stored against the supervisor agent, so this row
          // writes the same field the Agent Permission page does. Without it
          // the policy would still apply to group conversations with no way to
          // see or change it from the group.
          ...(sections.showConfigCard
            ? [
                {
                  avatar: (
                    <span className={styles.rowIcon}>
                      <Icon icon={Share2} />
                    </span>
                  ),
                  children: (
                    <PolicySelect
                      disabled={policiesDisabled}
                      options={topicSharePolicyOptions}
                      value={topicSharePolicy}
                      onChange={setTopicSharePolicy}
                    />
                  ),
                  desc: canEditPolicies
                    ? t('permission.page.groupTopicSharePolicyDesc')
                    : t('permission.noManagePermission'),
                  label: t('settingAgent.topicSharePolicy.title'),
                },
              ]
            : []),
        ],
        title: t('permission.page.memberGroup'),
      }
    : undefined;

  // Both rows write to the supervisor agent. Until group detail resolves one
  // there is no row to write to, so the whole card waits rather than offering
  // controls whose save would silently target nothing.
  const configGroup: FormGroupItem | undefined = sections.showConfigCard
    ? {
        children: [
          {
            avatar: (
              <span className={styles.rowIcon}>
                <Icon icon={Bot} />
              </span>
            ),
            children: (
              <PolicySelect
                disabled={policiesDisabled}
                options={modelPolicyOptions}
                value={modelPolicy}
                onChange={setModelPolicy}
              />
            ),
            desc: canEditPolicies
              ? t('permission.page.groupModelPolicyDesc')
              : t('permission.noManagePermission'),
            label: t('settingAgent.modelPolicy.title'),
          },
          {
            avatar: (
              <span className={styles.rowIcon}>
                <Icon icon={MonitorSmartphone} />
              </span>
            ),
            children: (
              <PolicySelect
                disabled={policiesDisabled}
                options={executionPolicyOptions}
                value={executionTargetPolicy}
                onChange={setExecutionTargetPolicy}
              />
            ),
            desc: canEditPolicies
              ? t('permission.page.groupDevicePolicyDesc')
              : t('permission.noManagePermission'),
            label: t('settingAgent.devicePolicy.title'),
          },
          {
            avatar: (
              <span className={styles.rowIcon}>
                <Icon icon={FolderLock} />
              </span>
            ),
            children: (
              <PolicySelect
                disabled={policiesDisabled}
                options={workingDirectoryPolicyOptions}
                value={workingDirectoryPolicy}
                onChange={setWorkingDirectoryPolicy}
              />
            ),
            desc: canEditPolicies
              ? t('permission.page.groupWorkingDirectoryPolicyDesc')
              : t('permission.noManagePermission'),
            label: t('settingAgent.workingDirectoryPolicy.title'),
          },
        ],
        title: t('permission.page.configGroup'),
      }
    : undefined;

  const ownershipGroup: FormGroupItem | undefined = openTransfer
    ? {
        children: [
          {
            avatar: (
              <span className={styles.rowIcon}>
                <Icon icon={UserRoundPlus} />
              </span>
            ),
            children: (
              <Button onClick={openTransfer}>
                {t('transfer.transferToMember', { ns: 'agent' })}
              </Button>
            ),
            desc: t('permission.page.groupTransferDesc'),
            label: t('permission.page.transferLabel'),
          },
        ],
        title: t('permission.page.ownershipGroup'),
      }
    : undefined;

  return (
    <>
      {/* A failed permission fetch must not read as "this group has no member
          permissions" — name the failure and keep a way back to the data. */}
      {accessError ? (
        <AsyncError error={accessError} variant={'inline'} onRetry={retryAccess} />
      ) : null}
      {/* Everything below describes what happens once the group is shared, so
          say that once, up front, instead of qualifying each control. */}
      {sections.showPrivateNotice ? (
        <Alert
          icon={<Icon icon={InfoIcon} />}
          style={{ width: '100%' }}
          title={t('permission.page.groupPrivateNotice')}
          type={'info'}
          variant={'outlined'}
        />
      ) : null}
      <Form
        collapsible={false}
        form={form}
        itemsType={'group'}
        variant={'filled'}
        items={[
          ...(memberGroup ? [memberGroup] : []),
          ...(configGroup ? [configGroup] : []),
          ...(ownershipGroup ? [ownershipGroup] : []),
        ]}
        {...FORM_STYLE}
      />
    </>
  );
});

PermissionForm.displayName = 'GroupPermissionForm';

export default PermissionForm;
