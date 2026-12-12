import { AcpSessionAdapter } from '../../core/acp/adapter';

/** Maps TRAE's standard ACP session updates into the shared event protocol. */
export class TraeAcpAdapter extends AcpSessionAdapter {
  constructor() {
    super({ provider: 'trae' });
  }
}
