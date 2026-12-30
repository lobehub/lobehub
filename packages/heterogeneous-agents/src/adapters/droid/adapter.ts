import { AcpSessionAdapter } from '../../core/acp/adapter';

/** Maps Factory Droid's standard ACP session updates into the shared event protocol. */
export class DroidAcpAdapter extends AcpSessionAdapter {
  constructor() {
    super({ eventPrefix: 'droid', provider: 'droid' });
  }
}
