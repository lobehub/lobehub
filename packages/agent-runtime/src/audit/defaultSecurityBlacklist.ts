import { type SecurityBlacklistConfig } from '@lobechat/types';

/**
 * Commands that print or open a file, matched as whole words so `headers`,
 * `category` or `service` do not count. Variants such as `zcat`, `nvim` and
 * `emacsclient` are listed because a word boundary would otherwise drop them.
 */
const ENV_READER_COMMAND =
  '\\b(?:[a-z]*cat|z?less|z?more|g?head|(?:g|multi)?tail|[a-z]*vim(?:diff)?|[a-z]*vi|[egr]?view|nano|emacs(?:client)?|code)\\b';

/**
 * `.env`, `.env.local`, `.envrc`, `.envs/…` at the start of a file name. The
 * character before the dot must not belong to an identifier or a call, which
 * leaves out `os.environ` and `process.env`. A shell escape (`\.env`) counts.
 */
const ENV_DOTFILE = '[^\\w)\\]\\\\]\\\\?\\.env(?:rc|s)?(?![A-Za-z])';

/**
 * `prod.env`, `app.env.local`, `app.envrc`: a named env file. It reads like a
 * property access, so the usual runtime objects are left out unless a folder
 * comes first, and so is anything that goes on as code (`c.env.DB`,
 * `Deno.env.get(…)`).
 */
const ENV_NAMED_FILE =
  '(?:[\\\\/]|[^\\w-](?!(?:process|meta|Deno|Bun|os|self|this)\\\\?\\.env))[\\w-]+\\\\?\\.env(?:rc)?(?:\\.[a-z][\\w-]*){0,3}(?![\\w.[(=/])';

/**
 * Default Security Blacklist
 *
 * These rules block execution and require human intervention by default.
 * Rules explicitly marked as 'required' can be bypassed by the user's own
 * auto-run mode; headless runs cannot ask anyone, so they get a blocked result.
 *
 * Note: `description` values are i18n keys (namespace: 'tool', prefix: 'securityBlacklist.')
 * and are translated in the intervention UI via `t(description)`.
 */
export const DEFAULT_SECURITY_BLACKLIST: SecurityBlacklistConfig = [
  // ==================== File System Dangers ====================
  //
  // rm rules use `semanticShell` predicates evaluated against the PARSED
  // command (segmented on ; | && with quote awareness, wrappers like
  // sudo/env/nohup unwrapped, targets classified) instead of raw-string
  // regex. Regex forms like `rm.*-r.*/\s*$` catastrophically false-positive:
  // `ls .../terminal-bench-regex-log/` matched because "term**rm**inal"
  // supplied `rm`, "-**r**egex" supplied `-r`, and the trailing `/` supplied
  // the root target — three harmless fragments spanning unrelated commands.
  //
  // The semantic predicates require: the resolved command IS `rm`, a
  // recursive flag is active, AND a target actually resolves to '/' or a
  // home directory. Note quoting cannot hide danger (`rm '-rf' /` is still
  // caught) because the shell strips quotes before argv.
  {
    description: 'securityBlacklist.rmHomeDir',
    match: {
      command: { type: 'semanticShell', predicate: 'rmRecursiveHomeTarget' },
    },
  },
  {
    description: 'securityBlacklist.rmRootDir',
    match: {
      command: { type: 'semanticShell', predicate: 'rmRecursiveRootTarget' },
    },
  },
  {
    description: 'securityBlacklist.rmForceRecursive',
    match: {
      command: { type: 'semanticShell', predicate: 'rmForceDotTarget' },
    },
  },

  // ==================== System Configuration Dangers ====================
  {
    description: 'securityBlacklist.etcPasswd',
    match: {
      command: {
        pattern: '.*(/etc/passwd|/etc/shadow).*',
        type: 'regex',
      },
    },
  },
  {
    description: 'securityBlacklist.sudoers',
    match: {
      command: {
        pattern: '.*/etc/sudoers.*',
        type: 'regex',
      },
    },
  },

  // ==================== Dangerous Commands ====================
  {
    description: 'securityBlacklist.forkBomb',
    match: {
      command: {
        pattern: '.*:\\(\\).*\\{.*\\|.*&.*\\};.*:.*',
        type: 'regex',
      },
    },
  },
  {
    description: 'securityBlacklist.ddDiskWrite',
    match: {
      command: {
        pattern: 'dd.*of=/dev/(sd|hd|nvme).*',
        type: 'regex',
      },
    },
  },
  {
    description: 'securityBlacklist.formatPartition',
    match: {
      command: {
        pattern: '(mkfs|fdisk|parted).*(/dev/(sd|hd|nvme)|/)',
        type: 'regex',
      },
    },
  },

  // ==================== Network & Remote Access Dangers ====================
  {
    description: 'securityBlacklist.disableFirewall',
    match: {
      command: {
        pattern: '(ufw\\s+disable|iptables\\s+-F|systemctl\\s+stop\\s+firewalld)',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.sshConfig',
    match: {
      command: {
        pattern: '.*(/etc/ssh/sshd_config).*',
        type: 'regex',
      },
    },
    policy: 'required',
  },

  // ==================== Package Manager Dangers ====================
  {
    description: 'securityBlacklist.removeSystemPackages',
    match: {
      command: {
        pattern: '(apt|yum|dnf|pacman)\\s+(remove|purge|erase).*(systemd|kernel|glibc|bash|sudo)',
        type: 'regex',
      },
    },
    policy: 'required',
  },

  // ==================== Kernel & System Core Dangers ====================
  {
    description: 'securityBlacklist.kernelParams',
    match: {
      command: {
        pattern: 'echo.*>/proc/sys/.*',
        type: 'regex',
      },
    },
  },
  {
    description: 'securityBlacklist.directMemoryAccess',
    match: {
      command: {
        pattern: '.*(/dev/(mem|kmem|port)).*',
        type: 'regex',
      },
    },
  },

  // ==================== Privilege Escalation Dangers ====================
  {
    description: 'securityBlacklist.chownSystemDirs',
    match: {
      command: {
        pattern: 'chown.*-R.*(/(etc|bin|sbin|usr|var|sys|proc)|~).*',
        type: 'regex',
      },
    },
  },
  {
    description: 'securityBlacklist.suidShells',
    match: {
      command: {
        pattern: 'chmod.*(4755|u\\+s).*(sh|bash|python|perl|ruby|node)',
        type: 'regex',
      },
    },
  },

  // ==================== Sensitive Information Leakage ====================
  {
    description: 'securityBlacklist.envFiles',
    match: {
      command: {
        pattern: `${ENV_READER_COMMAND}.*(?:${ENV_DOTFILE}|${ENV_NAMED_FILE})`,
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.envFiles',
    match: {
      path: {
        // `.env*` files and `.envs/` folders, or `<name>.env*` unless it is a
        // source file such as `vite.env.d.ts`
        pattern:
          '(?:^|[\\\\/])\\.env(?:rc|s)?(?![A-Za-z])|[^\\\\/]\\.env(?:rc)?(?![A-Za-z])(?!\\.(?:d\\.)?[cm]?[jt]sx?$)',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.sshPrivateKeys',
    match: {
      command: {
        pattern:
          '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*(id_rsa|id_ed25519|id_ecdsa)(?!\\.pub).*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.sshPrivateKeys',
    match: {
      path: {
        pattern: '.*/\\.ssh/(id_rsa|id_ed25519|id_ecdsa)$',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.awsCredentials',
    match: {
      command: {
        pattern: '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*/\\.aws/credentials.*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.awsCredentials',
    match: {
      path: {
        pattern: '.*/\\.aws/credentials.*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.dockerConfig',
    match: {
      command: {
        pattern: '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*/\\.docker/config\\.json.*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.dockerConfig',
    match: {
      path: {
        pattern: '.*/\\.docker/config\\.json$',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.kubeConfig',
    match: {
      command: {
        pattern: '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*/\\.kube/config.*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.kubeConfig',
    match: {
      path: {
        pattern: '.*/\\.kube/config$',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.gitCredentials',
    match: {
      command: {
        pattern: '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*/\\.git-credentials.*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.gitCredentials',
    match: {
      path: {
        pattern: '.*/\\.git-credentials$',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.npmrc',
    match: {
      command: {
        pattern: '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*/\\.npmrc.*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.npmrc',
    match: {
      path: {
        pattern: '.*/\\.npmrc$',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.historyFiles',
    match: {
      command: {
        pattern:
          '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*/\\.(bash_history|zsh_history|history).*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.historyFiles',
    match: {
      path: {
        pattern: '.*/\\.(bash_history|zsh_history|history)$',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.browserCredentials',
    match: {
      command: {
        pattern:
          '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*(Cookies|Login Data|Web Data).*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.gcpCredentials',
    match: {
      command: {
        pattern: '(cat|less|more|head|tail|vim|nano|vi|emacs|code).*/\\.config/gcloud/.*\\.json.*',
        type: 'regex',
      },
    },
    policy: 'required',
  },
  {
    description: 'securityBlacklist.gcpCredentials',
    match: {
      path: {
        pattern: '.*/\\.config/gcloud/.*\\.json$',
        type: 'regex',
      },
    },
    policy: 'required',
  },
];
