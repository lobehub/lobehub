import { registerAcceptanceCommands } from './commands/acceptance';
import { registerVerifyCommand } from './commands/acceptance/deprecatedVerify';
import { registerAgentCommand } from './commands/agent';
import { registerAgentGroupCommand } from './commands/agent-group';
import { registerAgentSignalCommand } from './commands/agent-signal';
import { registerAppCommand } from './commands/app';
import { registerArtboardCommand } from './commands/artboard';
import { registerArtifactCommand } from './commands/artifact';
import { registerAutomationCommand } from './commands/automation';
import { registerBotCommand } from './commands/bot';
import { registerBriefCommand } from './commands/brief';
import { registerCardCommand } from './commands/card';
import { registerChannelCommand } from './commands/channel';
import { registerCompletionCommand } from './commands/completion';
import { registerConfigCommand } from './commands/config';
import { registerConnectCommand } from './commands/connect';
import { registerConnectorCommand } from './commands/connector';
import { registerDashboardCommand } from './commands/dashboard';
import { registerDeviceCommand } from './commands/device';
import { registerDocCommand } from './commands/doc';
import { registerDoctorCommand } from './commands/doctor';
import { registerEmojiCommand } from './commands/emoji';
import { registerEvalCommand } from './commands/eval';
import { registerFileCommand } from './commands/file';
import { registerGenerateCommand } from './commands/generate';
import { registerGoalCommand } from './commands/goal';
import { registerHeteroCommand } from './commands/hetero';
import { registerInboxCommand } from './commands/inbox';
import { registerKbCommand } from './commands/kb';
import { registerLoginCommand } from './commands/login';
import { registerLogoutCommand } from './commands/logout';
import { registerManCommand } from './commands/man';
import { registerMarketCommand } from './commands/market';
import { registerMeetingCommand } from './commands/meeting';
import { registerMemoryCommand } from './commands/memory';
import { registerMessageCommand } from './commands/message';
import { registerMigrateCommand } from './commands/migrate';
import { registerModelCommand } from './commands/model';
import { registerNotificationCommand } from './commands/notification';
import { registerNotifyCommand } from './commands/notify';
import { registerProjectCommand } from './commands/project';
import { registerProviderCommand } from './commands/provider';
import { registerQuotaCommand } from './commands/quota';
import { registerReadCommand } from './commands/read';
import { registerRecallCommand } from './commands/recall';
import { registerSearchCommand } from './commands/search';
import { registerSessionGroupCommand } from './commands/session-group';
import { registerSkillCommand } from './commands/skill';
import { registerSlideCommand } from './commands/slide';
import { registerStatusCommand } from './commands/status';
import { registerTaskCommand } from './commands/task';
import { registerTermCommand } from './commands/term';
import { registerThreadCommand } from './commands/thread';
import { registerTopicCommand } from './commands/topic';
import { registerTraceCommand } from './commands/trace';
import { registerUpdateCommand } from './commands/update';
import { registerUserCommand } from './commands/user';
import { registerVaultCommand } from './commands/vault';
import { registerWebhookCommand } from './commands/webhook';
import { registerWidgetCommand } from './commands/widget';
import { registerWorkCommand } from './commands/work';
import { registerWorkspaceCommand } from './commands/workspace';
import { registerWrappedCommand } from './commands/wrapped';
import { createBaseProgram } from './programBase';
import { executeToolCall } from './tools';

export function createProgram() {
  const program = createBaseProgram();

  program
    .command('tool-worker', { hidden: true })
    .description('Internal command for isolated tool execution')
    .requiredOption('--api <name>')
    .requiredOption('--args-b64 <value>')
    .option('--timeout <ms>')
    .action(async (options: { api: string; argsB64: string; timeout?: string }) => {
      const argsStr = Buffer.from(options.argsB64, 'base64').toString('utf8');
      const parsedTimeout =
        options.timeout && options.timeout.trim()
          ? Number.parseInt(options.timeout, 10)
          : undefined;
      const result = await executeToolCall(
        options.api,
        argsStr,
        Number.isFinite(parsedTimeout) ? parsedTimeout : undefined,
      );
      process.stdout.write(JSON.stringify(result));
    });

  program
    .command('visitor-worker', { hidden: true })
    .description('Internal command: serve one share visitor behind the visitor fence')
    .action(async () => {
      const { runVisitorWorker } = await import('./device/visitorFence/worker');
      await runVisitorWorker();
    });

  registerLoginCommand(program);
  registerLogoutCommand(program);
  registerCompletionCommand(program);
  registerManCommand(program);
  registerConnectCommand(program);
  registerDeviceCommand(program);
  registerQuotaCommand(program);
  registerStatusCommand(program);
  registerDoctorCommand(program);
  registerDocCommand(program);
  registerSearchCommand(program);
  registerReadCommand(program);
  registerRecallCommand(program);
  registerKbCommand(program);
  registerMeetingCommand(program);
  registerMemoryCommand(program);
  registerAgentCommand(program);
  registerAgentGroupCommand(program);
  registerAgentSignalCommand(program);
  registerAppCommand(program);
  registerBotCommand(program);
  registerBriefCommand(program);
  registerArtboardCommand(program);
  registerChannelCommand(program);
  registerInboxCommand(program);
  registerCardCommand(program);
  registerEmojiCommand(program);
  registerGenerateCommand(program);
  registerGoalCommand(program);
  registerFileCommand(program);
  registerArtifactCommand(program);
  registerHeteroCommand(program);
  registerSkillCommand(program);
  registerSlideCommand(program);
  registerSessionGroupCommand(program);
  registerTaskCommand(program);
  registerTermCommand(program);
  registerThreadCommand(program);
  registerTopicCommand(program);
  registerWorkCommand(program);
  registerTraceCommand(program);
  registerMessageCommand(program);
  registerModelCommand(program);
  registerNotifyCommand(program);
  registerNotificationCommand(program);
  registerProviderCommand(program);
  registerProjectCommand(program);
  registerDashboardCommand(program);
  registerWidgetCommand(program);
  registerConnectorCommand(program);
  registerMarketCommand(program);
  registerVaultCommand(program);
  registerWebhookCommand(program);
  registerAutomationCommand(program);
  registerWorkspaceCommand(program);
  registerWrappedCommand(program);
  registerUserCommand(program);
  registerVerifyCommand(program);
  // First-class review-loop entry: `lh acceptance list|view|feedback|accept|reject`.
  registerAcceptanceCommands(program);
  registerConfigCommand(program);
  registerEvalCommand(program);
  registerMigrateCommand(program);
  registerUpdateCommand(program);

  // Only the root owns the CLI version. Enable this after registration so
  // existing subcommands retain their own option parsing conventions.
  return program.enablePositionalOptions();
}

export { cliPackageName, cliVersion } from './pkg';
