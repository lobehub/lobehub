/**
 * What a send may still do to the composer once it resumes after an await.
 *
 * A send waits before it dispatches — the project-directory preflight, a git
 * step, a scheduled-send request — and the composer stays live meanwhile: the
 * user may open another conversation or keep typing. The captured draft still
 * goes to the conversation it was written in (`sendToOrigin`), and only that
 * draft leaves the composer: one now showing another conversation, or holding
 * newer text, keeps what it has.
 */
export const resolveComposerHandoff = ({
  editorUnchanged,
  stillHere,
}: {
  /** The editor still holds exactly the text that is being sent. */
  editorUnchanged: boolean;
  /** The composer still belongs to the conversation the send started in. */
  stillHere: boolean;
}) => ({
  clearEditor: stillHere && editorUnchanged,
  sendToOrigin: !stillHere,
});
