import type {
  StreamSignalDeliveryMessage,
  StreamSignalMessage,
} from '@lobechat/device-gateway-client';

import type { HostCommand, HostEvent } from '../../host/hostCommands';
import type { GatewayLink, HostHandle } from '../sessionManager';

export class FakeGateway implements GatewayLink {
  connected = true;
  readonly sent: Array<Omit<StreamSignalMessage, 'type'>> = [];
  private listener?: (message: StreamSignalDeliveryMessage) => void;
  onStreamSignal(listener: (message: StreamSignalDeliveryMessage) => void) {
    this.listener = listener;
  }
  sendStreamSignal(signal: Omit<StreamSignalMessage, 'type'>) {
    this.sent.push(signal);
  }
  deliver(message: Omit<StreamSignalDeliveryMessage, 'type'>) {
    this.listener?.({ ...message, type: 'stream_signal' });
  }
}

export class FakeHost implements HostHandle {
  readonly commands: HostCommand[] = [];
  killed = false;
  private listener?: (event: HostEvent) => void;
  send(command: HostCommand) {
    this.commands.push(command);
  }
  onEvent(listener: (event: HostEvent) => void) {
    this.listener = listener;
  }
  kill() {
    this.killed = true;
  }
  emit(event: HostEvent) {
    this.listener?.(event);
  }
}
