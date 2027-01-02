import type { ConsentPrompt } from '../consent/desktopConsent';
import type { ConsentPanelContent } from '../native/protocol';

export type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * What the consent window draws, every string already translated: the helper's native panel on a
 * Mac, resources/consent.html elsewhere.
 */
export type ConsentWindowContent = ConsentPanelContent;

/** The note's title runs into its body: a Latin sentence needs a space after it, a CJK one none. */
const titled = (note: { body: string; title: string; tone: 'info' | 'warning' }) => ({
  ...note,
  title: /[.!?:]$/.test(note.title) ? `${note.title} ` : note.title,
});

const grouped = (code: string) =>
  code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;

/** The invited device's panel: whom it pairs with and the digits to check there; cancel only. */
export const invitedPairContent = (
  t: Translate,
  panel: { code: string; host: string },
  options: { expiresAt: number; platform: 'mac' | 'win' },
): ConsentWindowContent => ({
  actions: [{ choice: 'deny', label: t('streamingPair.cancel'), tone: 'secondary' }],
  code: grouped(panel.code),
  codeQuestion: t('streamingPair.invitedQuestion', { host: panel.host }),
  detail: t('streamingPair.invitedDetail', { host: panel.host }),
  expiresAt: options.expiresAt,
  eyebrow: t('streamingConsent.pairEyebrow'),
  here: options.platform === 'win' ? 'monitor' : 'laptop',
  message: t('streamingPair.invitedMessage', { host: panel.host }),
  platform: options.platform,
  timer: t('streamingPair.timer', { seconds: '{s}' }),
  viewerChanged: false,
  windowTitle: t('streamingConsent.pairTitle'),
});

/**
 * The consent window for `prompt`: who asks for what, the digits to compare when both ends signed,
 * why this one is unusual (a changed key, a viewer checking this device, an older LobeHub), and the
 * answers it may have. "Always" is offered only with digits to compare; deny comes last, quiet.
 */
export const consentContent = (
  t: Translate,
  prompt: ConsentPrompt,
  options: { expiresAt: number; platform: 'mac' | 'win' },
): ConsentWindowContent => {
  const viewer = prompt.viewerName;
  const simulator = prompt.scope === 'simulator';
  const pair = prompt.scope === 'pair';
  const pc = options.platform === 'win';
  const code = prompt.code;
  const note = (() => {
    switch (prompt.kind) {
      case 'changed': {
        return code
          ? {
              body: t('streamingConsent.changedNote'),
              title: t('streamingConsent.changedNoteTitle'),
              tone: 'warning' as const,
            }
          : {
              body: t('streamingConsent.changedUnverifiedNote'),
              title: t('streamingConsent.changedUnverifiedNoteTitle'),
              tone: 'warning' as const,
            };
      }
      case 'confirm': {
        return {
          body: t('streamingConsent.confirmNote'),
          title: t('streamingConsent.confirmNoteTitle'),
          tone: 'info' as const,
        };
      }
      default: {
        return prompt.unverified
          ? {
              body: t('streamingConsent.unverifiedNote'),
              title: t('streamingConsent.unverifiedNoteTitle'),
              tone: 'info' as const,
            }
          : undefined;
      }
    }
  })();
  const actions: ConsentWindowContent['actions'] = pair
    ? [
        { choice: 'allow', label: t('streamingConsent.pairMatch'), tone: 'primary' },
        { choice: 'deny', label: t('streamingConsent.deny'), tone: 'quiet' },
      ]
    : code
      ? [
          ...(prompt.offerAlways
            ? [
                {
                  choice: 'always' as const,
                  label: t('streamingConsent.alwaysMatch'),
                  tone: 'primary' as const,
                },
              ]
            : []),
          {
            choice: 'allow',
            label: t('streamingConsent.allowMatch'),
            tone: prompt.offerAlways ? 'secondary' : 'primary',
          },
          { choice: 'deny', label: t('streamingConsent.deny'), tone: 'quiet' },
        ]
      : [
          { choice: 'allow', label: t('streamingConsent.allowOnce'), tone: 'primary' },
          { choice: 'deny', label: t('streamingConsent.deny'), tone: 'quiet' },
        ];
  return {
    actions,
    ...(code && {
      code: grouped(code),
      codeQuestion: t('streamingConsent.codeQuestion', { viewer }),
    }),
    detail: pair
      ? t(pc ? 'streamingConsent.pairDetailPc' : 'streamingConsent.pairDetail', { viewer })
      : t(
          simulator
            ? 'streamingConsent.simulatorDetail'
            : pc
              ? 'streamingConsent.detailPc'
              : 'streamingConsent.detail',
        ),
    expiresAt: options.expiresAt,
    eyebrow: t(
      prompt.kind === 'changed'
        ? 'streamingConsent.eyebrowChanged'
        : prompt.kind === 'confirm'
          ? 'streamingConsent.eyebrowConfirm'
          : pair
            ? 'streamingConsent.pairEyebrow'
            : 'streamingConsent.eyebrow',
    ),
    ...(prompt.kind === 'changed' && { eyebrowTone: 'warning' as const }),
    here: simulator ? 'smartphone' : pc ? 'monitor' : 'laptop',
    message: t(
      pair
        ? pc
          ? 'streamingConsent.pairMessagePc'
          : 'streamingConsent.pairMessage'
        : simulator
          ? 'streamingConsent.simulatorMessage'
          : pc
            ? 'streamingConsent.messagePc'
            : 'streamingConsent.message',
      { viewer },
    ),
    ...(note && { note: titled(note) }),
    platform: options.platform,
    timer: t('streamingConsent.timer', { seconds: '{s}' }),
    viewerChanged: prompt.kind === 'changed',
    windowTitle: t(
      pair
        ? 'streamingConsent.pairTitle'
        : prompt.kind === 'changed'
          ? 'streamingConsent.changedTitle'
          : 'streamingConsent.title',
    ),
  };
};
