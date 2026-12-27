import { escapeXmlAttr } from '@lobechat/prompts';
import type { SourceDeviceMetadata } from '@lobechat/types';

import { BaseEveryUserContentProvider } from '../base/BaseEveryUserContentProvider';
import type { Message, ProcessorOptions } from '../types';

export interface SourceDeviceInjectorConfig {
  enabled?: boolean;
}

/**
 * Tells the model which of the user's machines each message was sent from.
 *
 * The server stamps `metadata.sourceDevice` on a user message sent from a
 * registered desktop app (after checking the sender owns the device). Every
 * such message gets a `<sent_from_device>` tag, so the model can tell "this
 * machine" apart from the user's other devices and follow a switch between
 * machines mid-conversation. The tag is derived from the persisted row, so it
 * reads the same when the turn is replayed from history.
 */
export class SourceDeviceInjector extends BaseEveryUserContentProvider {
  readonly name = 'SourceDeviceInjector';

  constructor(
    private config: SourceDeviceInjectorConfig = {},
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected buildContentForMessage(
    message: Message,
  ): { content: string; contextType: string } | null {
    if (!this.config.enabled) return null;

    const device = message.metadata?.sourceDevice as SourceDeviceMetadata | undefined;
    if (!device?.id) return null;

    const attrs = [`id="${escapeXmlAttr(device.id)}"`];
    if (device.name) attrs.push(`name="${escapeXmlAttr(device.name)}"`);
    if (device.platform) attrs.push(`os="${escapeXmlAttr(device.platform)}"`);

    return {
      content: `<sent_from_device ${attrs.join(' ')} />
The user sent this message from the device above. When they say "this computer", "my desktop" or ask about local files without naming a machine, they mean this one.`,
      contextType: 'user_source_device',
    };
  }
}
