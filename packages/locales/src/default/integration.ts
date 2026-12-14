export default {
  'github.automation.acceptOnMerge.description':
    'When a pull request linked to an acceptance is merged, mark the acceptance as accepted and complete its task.',
  'github.automation.acceptOnMerge.title': 'Accept deliveries on merge',
  'github.automation.description': 'What LobeHub does on its own when GitHub reports activity.',
  'github.automation.title': 'Automation',
  'github.automation.wakeOnCiFailure.description':
    'When a check fails, notify the agent that opened the pull request with the failing job log. At most three times per pull request.',
  'github.automation.wakeOnCiFailure.title': 'Notify agents on CI failure',
  'github.automation.wakeOnReview.description':
    'When a reviewer requests changes or comments, deliver the feedback to the agent that opened the pull request.',
  'github.automation.wakeOnReview.title': 'Notify agents on review feedback',
  'github.comments.commentOnPrivateRepositories.description':
    'Post one comment linking the acceptance and the conversation behind the pull request.',
  'github.comments.commentOnPrivateRepositories.title': 'Private repositories',
  'github.comments.commentOnPublicRepositories.description':
    'Off by default: a public thread is not the place for links into your workspace.',
  'github.comments.commentOnPublicRepositories.title': 'Public repositories',
  'github.comments.description':
    'Leave a comment on pull requests with links back to the LobeHub acceptance and conversation.',
  'github.comments.title': 'Comments in GitHub',
  'github.connections.allRepositories': 'All repositories',
  'github.connections.connect': 'Connect account',
  'github.connections.connectedOn': 'Connected {{date}}',
  'github.connections.empty':
    'No account connected yet. Install the LobeHub app on your GitHub account or organization to get started.',
  'github.connections.enabledBy': 'Enabled by {{login}} · {{date}}',
  'github.connections.manageOnGithub': 'Manage on GitHub',
  'github.connections.notConfigured':
    'This deployment has no GitHub App configured, so connecting is unavailable. Ask an administrator to set the GitHub App environment variables.',
  'github.connections.organization': 'Organization',
  'github.connections.personal': 'Personal account',
  'github.connections.selectedRepositories': '{{count}} repositories',
  'github.connections.status.connected': 'Connected',
  'github.connections.status.suspended': 'Suspended',
  'github.info.docsLink': 'Read the guide',
  'github.info.enabledBy': 'Enabled by',
  'github.info.notConfigured': 'Not configured on this deployment',
  'github.info.notConnected': 'Not connected',
  'github.info.status': 'Status',
  'github.installResult.error.authorization_required':
    'Connecting needs your GitHub authorization, so we can check that you can access this installation. Please try Connect account again.',
  'github.installResult.error.exchange_failed':
    'GitHub did not accept the authorization code. Please try connecting again.',
  'github.installResult.error.identity_taken':
    'This GitHub account is already linked to another LobeHub user.',
  'github.installResult.error.installation_fetch_failed':
    'Could not read the installation from GitHub. Please try again.',
  'github.installResult.error.installation_not_yours':
    'The GitHub account you authorized cannot access this installation.',
  'github.installResult.error.installation_taken':
    'This installation is already connected to another LobeHub account or workspace.',
  'github.installResult.error.missing_installation': 'GitHub did not report an installation.',
  'github.installResult.error.session_mismatch':
    'This connection was started by a different LobeHub account. Sign in with that account, or start again from Connect account.',
  'github.installResult.error.unknown': 'Connecting GitHub failed ({{code}}).',
  'github.installResult.error.workspace_forbidden':
    'Only workspace members can connect GitHub here.',
  'github.installResult.success': 'GitHub connected: {{account}}',
  'github.installResult.updated': 'GitHub installation updated',
  'github.pending.confirm': 'Connect',
  'github.pending.content':
    'GitHub reports that the LobeHub app was installed on {{account}}. Connect that installation to this account? Its pull requests will be tracked here.',
  'github.pending.failed':
    'Could not connect the installation. Please try again from Connect account.',
  'github.pending.title': 'Connect GitHub installation',
  'github.connectorPage.description':
    'Connect your account to give agents GitHub tools. Install the app to sync pull requests, CI results and reviews.',
  'github.repositoryAccess.description':
    'Install the LobeHub app to sync pull request activity and use repositories in projects and environments.',
  'github.repositoryAccess.title': 'Repository access',
  'linear.connections.connect': 'Connect workspace',
  'linear.connections.connectedAs': 'Connected as {{name}} · {{date}}',
  'linear.connections.empty': 'No Linear workspace connected yet.',
  'linear.connections.enabledBy': 'Connected by {{name}} · {{date}}',
  'linear.connections.notConfigured':
    'This deployment has no Linear application configured, so connecting is unavailable. Ask an administrator to set the Linear environment variables.',
  'linear.connections.openInLinear': 'Open in Linear',
  'linear.connections.status.connected': 'Connected',
  'linear.connections.title': 'Connections',
  'linear.disconnect.confirm': 'Disconnect',
  'linear.disconnect.content':
    'Disconnect {{account}}? LobeHub will no longer have access to this Linear workspace.',
  'linear.disconnect.failed': 'Could not disconnect. Please try again.',
  'linear.disconnect.success': 'Linear disconnected',
  'linear.disconnect.title': 'Disconnect Linear',
  'linear.docsLink': 'Read the guide',
  'linear.connectorPage.description':
    'Connect your account to give agents Linear tools. Connect a workspace to import its issues into projects.',
  'linear.installResult.error.access_denied': 'Authorization was cancelled on Linear.',
  'linear.installResult.error.exchange_failed':
    'Linear did not accept the authorization. Please try connecting again.',
  'linear.installResult.error.invalid_state':
    'The connection request expired. Please start again from Connect workspace.',
  'linear.installResult.error.missing_code': 'Linear did not return an authorization code.',
  'linear.installResult.error.save_failed':
    'Linear authorized the connection, but LobeHub could not save it. Please try connecting again.',
  'linear.installResult.error.unknown': 'Connecting Linear failed ({{code}}).',
  'linear.installResult.error.workspace_forbidden':
    'Only workspace members can connect Linear here.',
  'linear.installResult.success': 'Linear connected: {{account}}',
  'linear.sync.error.generic': 'Linear sync failed. Please try again.',
  'linear.sync.error.reconnect':
    'The Linear connection has expired. Reconnect the workspace, then try again.',
  'linear.sync.filter.allProjects': 'All projects',
  'linear.sync.filter.noProject': 'No project',
  'linear.sync.filter.project': 'Linear project',
  'linear.sync.filter.projectHint':
    'Keep all projects to include every issue in the team, or pick No project for issues not in any project.',
  'linear.sync.filter.states': 'Issue states to sync',
  'linear.sync.filter.statesHint': 'Canceled issues are left out by default.',
  'linear.sync.filter.statesSummary': '{{count}} states',
  'linear.sync.filter.team': 'Linear team',
  'linear.sync.filter.teamPlaceholder': 'Choose a team',
  'linear.sync.importIssues': 'Import issues',
  'linear.sync.job.background':
    'You can close this window; the sync keeps running and you will be notified when it ends. The outcome is also listed under Sync runs in Advanced settings.',
  'linear.sync.job.close': 'Done',
  'linear.sync.job.continuesInBackground':
    'The sync continues in the background. You will be notified when it ends.',
  'linear.sync.job.done': 'Sync finished',
  'linear.sync.job.error.canceled': 'Stopped; tasks created before then are kept',
  'linear.sync.job.error.timeout':
    'The sync stopped making progress and was cut off. Start it again.',
  'linear.sync.job.error.unavailable':
    'The project, rule or Linear connection is no longer available.',
  'linear.sync.job.failed': 'Sync failed',
  'linear.sync.job.finished': 'Linear sync finished: {{result}}',
  'linear.sync.job.inProgress': 'Syncing…',
  'linear.sync.job.inProgressCreated': 'Syncing in the background · {{count}} created so far',
  'linear.sync.job.keptLocalEdits': '{{count}} tasks were edited in LobeHub; your edits were kept.',
  'linear.sync.job.leave': 'Continue in background',
  'linear.sync.job.listTitle': 'Sync runs',
  'linear.sync.job.runningIssues': 'Syncing {{count}} issues…',
  'linear.sync.job.runningRule': 'Syncing everything the rule matches…',
  'linear.sync.job.skipReason.closed': 'Closed in Linear and never imported',
  'linear.sync.job.skipReason.commentsFailed':
    'Task synced, but its comments could not be; the next sync retries them',
  'linear.sync.job.skipReason.failed': 'Could not be written; the next sync retries it',
  'linear.sync.job.skipReason.labelsFailed':
    'Task synced, but its labels could not be; the next sync retries them',
  'linear.sync.job.skipReason.live':
    'Archived in Linear, but the task has a live schedule or an open goal; a later sync archives it',
  'linear.sync.job.skipReason.missing': 'No longer in Linear, or not visible to this connection',
  'linear.sync.job.skipReason.running': 'Task is running, so it was not closed',
  'linear.sync.job.skipReason.unavailable': 'Task is in the trash or not visible to you',
  'linear.sync.job.skippedTitle': '{{count}} skipped',
  'linear.sync.job.stop': 'Stop',
  'linear.sync.job.stopFailed': 'Could not stop the sync. Try again.',
  'linear.sync.job.stopped': 'Sync stopped',
  'linear.sync.job.stopping': 'Stopping once the current batch is written…',
  'linear.sync.job.titleIssues': 'Import {{count}} issues',
  'linear.sync.job.titleRule': 'Rule: {{rule}}',
  'linear.sync.job.titleRuleDeleted': 'Rule (deleted)',
  'linear.sync.list.count': '{{count}} issues',
  'linear.sync.list.countAtLeast': '{{count}}+ issues',
  'linear.sync.list.empty': 'No issues match these filters.',
  'linear.sync.list.linked': 'Synced · {{task}}',
  'linear.sync.list.loadMore': 'Load more',
  'linear.sync.list.loaded': '{{count}} loaded',
  'linear.sync.list.openInLinear': 'Open in Linear',
  'linear.sync.list.pickTeam': 'Choose a team to see its issues.',
  'linear.sync.list.selectAll': 'Select all {{count}} loaded',
  'linear.sync.list.selected': '{{count}} selected',
  'linear.sync.modal.importNone': 'Import issues',
  'linear.sync.modal.importSelected': 'Import {{count}} issues',
  'linear.sync.modal.oneWayHint': 'One-way sync. Nothing in Linear is changed.',
  'linear.sync.modal.saveRule': 'Save as rule and sync all',
  'linear.sync.modal.saveRuleHint':
    'Sync every issue matching these filters now, and keep the filters to sync again later',
  'linear.sync.modal.title': 'Import issues from {{account}}',
  'linear.sync.options.importTitle': 'Import options',
  'linear.sync.options.includeArchived': 'Include archived issues',
  'linear.sync.options.includeArchivedDesc':
    'Also list and import issues archived in Linear, and archive their tasks here too',
  'linear.sync.options.includeArchivedRuleDesc':
    'Also sync issues archived in Linear that match this rule, and archive their tasks',
  'linear.sync.options.syncComments': 'Sync comments',
  'linear.sync.options.syncCommentsDesc':
    "Copy each issue's Linear comments into the task's activity, keeping the author and time",
  'linear.sync.options.syncCommentsRuleDesc':
    'Tasks already synced also get the comments they are missing',
  'linear.sync.options.syncLabels': 'Sync labels',
  'linear.sync.options.syncLabelsDesc':
    "Add each issue's Linear labels to the task, creating any that don't exist yet",
  'linear.sync.options.syncLabelsRuleDesc':
    'Synced tasks this rule still matches also pick up label changes made in Linear',
  'linear.sync.options.syncTitle': 'Sync options',
  'linear.sync.project.connect': 'Connect Linear',
  'linear.sync.project.description':
    'Turn Linear issues into tasks of this project, one by one or through a saved team or project rule. Syncing is one way: nothing in Linear is changed.',
  'linear.sync.project.entry': 'Sync from Linear',
  'linear.sync.project.noConnection': 'No Linear workspace is connected yet.',
  'linear.sync.project.title': 'Sync from Linear',
  'linear.sync.projectHint':
    'To sync issues into a project, open the project and go to Settings → Advanced.',
  'linear.sync.result.archived': '{{count}} archived',
  'linear.sync.result.closed': '{{count}} closed',
  'linear.sync.result.commentsImported': '{{count}} comments added',
  'linear.sync.result.labelsSynced': 'Labels updated on {{count}} tasks',
  'linear.sync.result.created': '{{count}} created',
  'linear.sync.result.keptLocalEdits': '{{count}} kept local edits',
  'linear.sync.result.skipped': '{{count}} skipped',
  'linear.sync.result.truncated': 'more issues remain, sync again to continue',
  'linear.sync.result.upToDate': 'Already up to date',
  'linear.sync.result.updated': '{{count}} updated',
  'linear.sync.rules.delete': 'Delete rule',
  'linear.sync.rules.deleteContent':
    'Tasks already synced stay as they are. Only the saved filter is removed.',
  'linear.sync.rules.deleteTitle': 'Delete this sync rule?',
  'linear.sync.rules.disconnected':
    'Its Linear workspace is disconnected. Reconnect it to sync, or delete the rule.',
  'linear.sync.rules.lastRun': 'Last synced {{time}} · {{result}}',
  'linear.sync.rules.loadFailed': 'Could not load sync rules',
  'linear.sync.rules.neverRun': 'Not synced yet',
  'linear.sync.rules.run': 'Sync now',
  'linear.sync.rules.running': 'Syncing',
  'linear.sync.rules.title': 'Sync rules',
  'linear.sync.state.backlog': 'Backlog',
  'linear.sync.state.canceled': 'Canceled',
  'linear.sync.state.completed': 'Completed',
  'linear.sync.state.started': 'In progress',
  'linear.sync.state.triage': 'Triage',
  'linear.sync.state.unstarted': 'Todo',
  'linear.sync.viewerDisabled': 'Viewers cannot import issues into tasks',
  'linear.sync.wizard.back': 'Back',
  'linear.sync.wizard.next': 'Next',
  'scmEvent.details': 'Details',
  'scmEvent.failedChecks': '{{count}} checks failed',
  'scmEvent.hideLog': 'Hide log',
  'scmEvent.kind.ci_failed': 'CI failed',
  'scmEvent.kind.review_changes_requested': 'Changes requested',
  'scmEvent.kind.review_commented': 'Review comment',
  'scmEvent.showLog': 'Show log',
  'mcpEvent.eventCount_one': '{{count}} event',
  'mcpEvent.eventCount_other': '{{count}} events',
  'mcpEvent.omitted': '{{count}} not listed',
  'mcpEvent.showData': 'Show data',
  'mcpEvent.hideData': 'Hide data',
  'mcpEvent.truncated': 'Possible gap',
  'mcpEvent.truncatedDesc': 'Some events before these may not have arrived.',
  'mcpEvent.notice.subscription_terminated': 'Subscription ended',
  'mcpEvent.noticeReason.reconnectToResubscribe':
    'The connector revoked access. Reconnect it, then ask the agent to subscribe again.',
  'mcpEvent.noticeReason.event_unavailable': 'The connector no longer offers this event',
  'mcpEvent.noticeReason.unknown': 'The connector ended the subscription',
  'mcpEvent.senderCaption': 'Event subscription',
  'webhookEvent.callCount_one': '{{count}} call',
  'webhookEvent.callCount_other': '{{count}} calls',
  'webhookEvent.defaultName': 'Webhook',
  'webhookEvent.senderCaption': 'Webhook',
  'webhookEvent.test': 'Test',
};
