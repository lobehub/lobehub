import { AcpSessionAdapter } from '../../core/acp/adapter';

/** Maps Cursor's standard ACP session updates into the shared event protocol. */
export class CursorAcpAdapter extends AcpSessionAdapter {
  constructor() {
    super({ eventPrefix: 'cursor', provider: 'cursor' });
  }
}
