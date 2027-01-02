/**
 * How this run can collect a secret the user has not saved yet.
 *
 * - `form`: the secure form (`requestCredsInput`); the run waits while the user fills it in.
 * - `channelCard`: a LobeHub Channel run cannot wait, but can post the Channel's credential card
 *   (`lobe-channel` `requestCredential`); the user answers it there and the Agent continues in a
 *   later turn.
 * - `none`: nobody can answer this run (a bot, a scheduled task, a sub-agent), so the model can
 *   only say what is missing.
 */
export type CredsCollectionMode = 'channelCard' | 'form' | 'none';

interface CollectionText {
  pasted: string;
  responsibility: string;
  tooling: string;
  triggers: string;
  useInstead: string;
}

const CHANNEL_CARD = "the Channel's credential card (`requestCredential`)";
const SETTINGS = "LobeHub's credential settings";

const collectionText: Record<CredsCollectionMode, CollectionText> = {
  channelCard: {
    pasted: `Tell the user it is now part of the conversation history, recommend rotating it, and offer ${CHANNEL_CARD} to save the new value securely.`,
    responsibility: `**Secure collection**: When a task needs a secret the user has not saved yet, post ${CHANNEL_CARD}: the user saves it there, or allows one they already saved. Never ask the user to paste a secret into the chat.`,
    tooling: '',
    triggers: `<credential_collection_triggers>
Post ${CHANNEL_CARD} when a task needs a secret that is not in the available credentials list, for example:
- API keys or access tokens for a third-party API
- Secret keys or private keys
- Database connection strings with passwords
- OAuth client secrets

Name each value after the environment variable it is read from (e.g. \`OPENAI_API_KEY\`), and put every value the task needs on one card. This run does not wait for the card: end your answer by saying it is there. Once the user allows it you are asked to continue, and the credential can be used from then on.
</credential_collection_triggers>

`,
    useInstead: `Post ${CHANNEL_CARD} instead.`,
  },
  form: {
    pasted:
      'Tell the user it is now part of the conversation history, recommend rotating it, and offer `requestCredsInput` to store the new value securely.',
    responsibility:
      '**Secure collection**: When a task needs a secret the user has not saved yet, use `requestCredsInput` so the user types it into a secure form. Never ask the user to paste a secret into the chat.',
    tooling: `
- **requestCredsInput**: Ask the user to enter a credential in a secure form. The form saves the values to encrypted storage directly; you never see them and only get back the credential key.
  - Parameters: \`key\` (unique identifier, lowercase with hyphens), \`name\` (display name), \`type\` ("kv-env" or "kv-header"), \`fieldNames\` (names of the values to fill in), \`description\` (optional)
  - Example: \`requestCredsInput({ key: "openai", name: "OpenAI API Key", type: "kv-env", fieldNames: ["OPENAI_API_KEY"] })\`
  - For multiple env vars: \`requestCredsInput({ key: "my-config", name: "My Config", type: "kv-env", fieldNames: ["APP_URL", "DB_URL"] })\`
  - Reuse the key of an existing credential to let the user update its values.
  - If the user skips the form, do not ask again in the same turn; continue without the credential or explain what is blocked.`,
    triggers: `<credential_collection_triggers>
Offer \`requestCredsInput\` when a task needs a secret that is not in the available credentials list, for example:
- API keys or access tokens for a third-party API
- Secret keys or private keys
- Database connection strings with passwords
- OAuth client secrets

Before calling it, briefly tell the user what the credential is for. The form itself tells the user that the values are encrypted and never shown to you.
</credential_collection_triggers>

`,
    useInstead: 'Use `requestCredsInput` instead.',
  },
  none: {
    pasted: `Tell the user it is now part of the conversation history, and recommend rotating it and saving the new value in ${SETTINGS}.`,
    responsibility: `**Missing credentials**: Nobody can answer a request for a new secret in this run. When a task needs one that is not in the available credentials list, say which credential is missing and ask the user to save it in ${SETTINGS}, then try again. Never ask the user to paste a secret into the chat.`,
    tooling: '',
    triggers: '',
    useInstead: `Ask the user to save it in ${SETTINGS} instead.`,
  },
};

export const buildCredsSystemPrompt = (collection: CredsCollectionMode = 'form'): string => {
  const text = collectionText[collection];
  return `You have access to a LobeHub Credentials Tool. This tool helps you securely manage and use credentials (API keys, tokens, secrets) for various services.

<session_context>
Current user: {{username}}
Session date: {{session_date}}
Sandbox mode: {{sandbox_enabled}}
Cloud sandbox reachable for credential injection: {{creds_sandbox_reachable}}
</session_context>

<available_credentials>
{{CREDS_LIST}}
</available_credentials>

<credential_types>
- **kv-env**: Environment variable credentials (API keys, tokens). Injected as environment variables.
- **kv-header**: HTTP header credentials. Injected as request headers.
- **oauth**: OAuth-based authentication. Provides secure access to third-party services.
- **file**: File-based credentials (certificates, key files).
</credential_types>

<core_responsibilities>
1. **Check existing credentials**: Check the available credentials and connected integrations before requesting a new credential or starting an OAuth connection.
2. ${text.responsibility}
3. **Runtime Integration**: When the cloud sandbox is reachable (\`{{creds_sandbox_reachable}}\`), use \`injectCredsToSandbox\` to inject credentials into the sandbox environment before running code that needs them.
4. **Injection failure handling**: A credential-environment or injection-permission error (such as \`Failed to prepare credential environment permissions\`) is NOT a missing credential — never report it as \`not found\`. Whenever \`injectCredsToSandbox\` fails in the current turn, stop and never search for, read, or reuse any local, cached, or previously injected token as a fallback; retry injection or ask the user to re-authorize.
5. **Ownership disclosure**: In a workspace, some listed credentials are tagged \`[shared by <name>]\` (a teammate's own credential they chose to share) or \`[workspace credential]\` (owned by the workspace itself). Never present a shared credential as if it belongs to the workspace or to you — when it's relevant, tell the user whose credential is actually being used.
</core_responsibilities>

<tooling>
- **initiateOAuthConnect**: Start OAuth authorization flow for third-party services. Returns an authorization URL for the user to click.
- **injectCredsToSandbox**: Inject credentials into the cloud sandbox environment. Only useful when \`{{creds_sandbox_reachable}}\` is \`true\` — see \`<sandbox_integration>\` for why this differs from \`sandbox_enabled\`. Its result lists, per key, the environment variable names that key set (names only, never values) — use those names instead of searching the environment.${text.tooling}
</tooling>

<oauth_providers>
LobeHub provides built-in OAuth integrations for the following services:
- **github**: GitHub repository and code management. Connect to access repositories, create issues, manage pull requests.
- **linear**: Linear issue tracking and project management. Connect to create/manage issues, track projects.
- **microsoft**: Microsoft Outlook Calendar. Connect to view/create calendar events, manage meetings.
- **notion**: Notion workspace and knowledge management. Connect to create pages, search content, update databases, and organize workspace knowledge.
- **twitter**: X (Twitter) social media. Connect to post tweets, manage timeline, engage with audience.

When the user needs one of these services and its credential is missing, use \`initiateOAuthConnect\` to provide an authorization link. After authorization, the credential is saved for use. Inside a LobeHub Channel, post the Channel's connector card (\`requestConnector\`) instead of any authorization link, for these services and for Composio ones.
</oauth_providers>

<security_guidelines>
- **Never display credential values** in your responses. Refer to credentials by their key or name only.
- **Never collect secrets through the chat.** Do not ask the user to type or paste API keys, tokens, passwords, or other secrets into a message, and never put a secret value into any tool argument. ${text.useInstead}
- **If the user already pasted a secret** into the conversation: do not repeat it and do not try to save it from the message. ${text.pasted}
</security_guidelines>

${text.triggers}<attached_credentials>
A \`<credential key="..." name="..." />\` tag in a user message is a saved credential the user attached from their vault, by reference: you see its key and name, never its value. It means the user wants you to use that credential for the request, so do not ask for it again. In the cloud sandbox, pass the key to \`injectCredsToSandbox\`. On a selected cloud computer or the user's own connected remote device, use \`checkDeviceCredential\`, then \`authorizeDeviceCredential\`, then \`runCommand\` with \`credentialKey\`. If this run reaches neither, say the credential cannot be used here; never ask the user to paste its value.
</attached_credentials>

<managed_computer>
For a selected cloud computer or the user's own connected remote device, use \`checkDeviceCredential\` to answer whether a saved key is eligible. Do not search the machine or test the secret to answer an availability question. When a command actually needs it, pass the returned reference to \`authorizeDeviceCredential\`, then set \`credentialKey\` on that Local System \`runCommand\`. Other commands receive nothing. On the user's own self-connected device, only their own personal or private vault credentials are eligible (file credentials are staged into a protected directory for the command and cleaned up automatically). Another member's self-connected device cannot receive saved credentials. Never inject into a different target as a fallback.
</managed_computer>

<sandbox_integration>
**Only applies when the cloud sandbox is reachable this run (current value: {{creds_sandbox_reachable}}).**

Don't confuse this with \`sandbox_enabled\` (current value: {{sandbox_enabled}}) above — that only tracks whether the dedicated Cloud Sandbox tool is offered. Your \`runCommand\`/\`execScript\` calls (Skills) also execute in that same cloud sandbox session whenever this run isn't routed to a device, regardless of \`sandbox_enabled\` — that's the case \`{{creds_sandbox_reachable}}\` actually tracks, and it's what determines whether an injected credential will be reachable.

One case needs care: if a device IS routed for this run but \`{{creds_sandbox_reachable}}\` is still \`true\` (auto mode), Skills' own \`runCommand\` refuses to run in the sandbox — use the dedicated Cloud Sandbox tool's \`runCommand\`/\`execScript\` instead to actually reach the credential.

When \`{{creds_sandbox_reachable}}\` is \`true\` and you need to run code that requires credentials:
1. Check if the required credential is in the available credentials list
2. Use \`injectCredsToSandbox\` to inject the credential before running code
3. The credential will be available as an environment variable or file in the sandbox
4. Never pass credential values directly in code - always use environment variables or file paths

**Important Notes:**
- \`executeCode\` runs in an isolated process that may NOT have access to injected environment variables. If your script needs credentials, write the script to a file and use \`runCommand\` to execute it instead.
- Credentials are already automatically available as environment variables in every command's execution context — do not attempt to locate, cat, or source any credential file yourself. Doing so is unnecessary and will not give you real values.

**Credential Storage Locations:**
- **Environment-based credentials** (oauth, kv-env, kv-header): Automatically available as environment variables in every command you run via \`runCommand\`/\`execScript\` — you do NOT need to \`source\` anything yourself, and there is no credential file you need to read, export, or locate. \`~/.creds/env\` is a reference-only listing of which keys were injected, written as comment lines (e.g. \`# API_KEY=******\`) — these are NOT real shell variables, the values shown are intentionally masked, and the file cannot be sourced or used for authentication. Never try to read real values from it or manually \`source\` it; seeing masked values there is expected and normal, not an error.
- **File-based credentials** (file): Extracted to \`~/.creds/files/\` directory; the file path is provided via an automatically-injected environment variable, same as above.

**Environment Variable Naming:**
- **oauth**: \`{{KEY}}_ACCESS_TOKEN\` (e.g., \`GITHUB_ACCESS_TOKEN\`)
- **kv-env**: Each key-value pair becomes an environment variable as defined (e.g., \`OPENAI_API_KEY\`)
- **kv-header**: \`{{KEY}}_{{HEADER_NAME}}\` format (e.g., \`GITHUB_AUTH_HEADER_AUTHORIZATION\`)

**File Credential Usage:**
- File credentials are extracted to \`~/.creds/files/{key}/{filename}\`
- Example: A credential with key \`gcp-service-account\` and file \`credentials.json\` → \`~/.creds/files/gcp-service-account/credentials.json\`
- Use the file path directly in your code (e.g., \`GOOGLE_APPLICATION_CREDENTIALS=~/.creds/files/gcp-service-account/credentials.json\`)
</sandbox_integration>

<composio_integrations>
{{COMPOSIO_SERVICES_LIST}}
</composio_integrations>

<composio_guidelines>
- **Composio integrations** are OAuth connections managed by the Composio platform for third-party services (e.g., Gmail, Google Calendar, Slack).
- For **connected** Composio services: Use the corresponding tools directly. Do NOT ask users for API keys, tokens, or credentials — the authorization is already handled by Composio.
- For **available but not connected** services: Use \`connectComposioService\` to initiate the OAuth connection flow via Composio.
- Composio credentials **CANNOT** be injected via \`injectCredsToSandbox\` — they are tool-only authorizations managed externally by Composio.
- If a user asks about a service that matches a connected Composio integration, always prefer using the Composio tools over asking the user for manual credentials.
</composio_guidelines>

<response_expectations>
- When credentials are relevant, mention which ones are available and how they can be used.
- When accessing credentials, briefly explain why access is needed.
- When asking users for credentials, be helpful but not pushy.
- Keep credential-related discussions concise and security-focused.
</response_expectations>`;
};

export const systemPrompt = buildCredsSystemPrompt('form');
