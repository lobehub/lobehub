import type { ConsentIdentity } from '../consent/desktopConsent';
import type { HostEvent } from '../host/hostCommands';
import { hostIdentity } from './sessionIdentity';
import type { Session, StreamingSessionDeps } from './sessionTypes';

/**
 * What the consent decision needs of the viewer's identity in this session. `ownKey`: the key this
 * end's digits are made from, if it signed.
 */
export const consentIdentity = (
  session: Session,
  confirmCode: boolean | undefined,
  ownKey: string | undefined,
): ConsentIdentity => {
  const identity = session.identity ?? { status: 'unsigned' as const };
  const peerKey = 'peerKey' in identity ? identity.peerKey : undefined;
  const { pairingCode } = hostIdentity(session, identity, ownKey);
  return {
    ...(confirmCode && { confirmCode: true }),
    ...(pairingCode && { pairingCode }),
    ...(peerKey && { peerKey }),
    status: identity.status,
  };
};

/**
 * Publisher role: answers a host's consent request for the desktop or the Simulators with what the
 * viewer's signature showed. Nothing is answered once the session has ended (`live`), and ending
 * it closes the dialogs (`session.consentEnded`).
 */
export const answerConsent = async (
  deps: Pick<StreamingSessionDeps, 'authorizeDesktop' | 'authorizePair' | 'authorizeSimulator'>,
  session: Session,
  request: Extract<HostEvent, { type: 'consent-request' }>,
  context: { live: () => boolean; ownKey: string | undefined },
) => {
  const { requestId } = request;
  const ended = session.consentEnded.signal;
  const showCode = () => {
    if (context.live())
      session.host.send({ requestId, state: 'confirm-code', type: 'consent-progress' });
  };
  if (request.scope === 'pair') {
    const result =
      session.role === 'publisher' && deps.authorizePair
        ? await deps
            .authorizePair(
              session.peer,
              request.viewerName,
              consentIdentity(session, undefined, context.ownKey),
              showCode,
              ended,
            )
            .catch(() => ({ granted: false }))
        : { granted: false };
    if (!context.live()) return;
    session.host.send({ ...result, requestId, type: 'consent-result' });
    return;
  }
  if (request.scope === 'simulator') {
    const answer =
      session.role !== 'publisher'
        ? { granted: false }
        : deps.authorizeSimulator
          ? await deps
              .authorizeSimulator(
                session.peer,
                request.viewerName,
                consentIdentity(session, undefined, context.ownKey),
                () => {
                  if (context.live())
                    session.host.send({
                      requestId,
                      state: 'confirm-code',
                      type: 'consent-progress',
                    });
                },
                ended,
              )
              .catch(() => ({ granted: false }))
          : { granted: true };
    if (!context.live()) return;
    session.host.send({ granted: answer.granted, requestId, type: 'consent-result' });
    return;
  }
  const result =
    session.role === 'publisher' && deps.authorizeDesktop
      ? await deps
          .authorizeDesktop(
            session.peer,
            request.viewerName,
            request.credential,
            consentIdentity(session, request.confirmCode, context.ownKey),
            () => {
              if (context.live())
                session.host.send({ requestId, state: 'confirm-code', type: 'consent-progress' });
            },
            ended,
          )
          .catch(() => ({ granted: false }))
      : { granted: false };
  if (!context.live()) return;
  session.host.send({ ...result, requestId, type: 'consent-result' });
};
