import { signWebhookResponse } from './crypto';
import type {
  QQAccessTokenResponse,
  QQGatewayUrlResponse,
  QQSendMessageParams,
  QQSendMessageResponse,
} from './types';
import { QQ_MSG_TYPE } from './types';

const AUTH_URL = 'https://bots.qq.com/app/getAppAccessToken';
const API_BASE_URL = 'https://api.sgroup.qq.com';
const MAX_TEXT_LENGTH = 2000;

export class QQApiClient {
  private readonly appId: string;
  private readonly clientSecret: string;
  private cachedToken?: string;
  private tokenExpiresAt = 0;

  constructor(appId: string, clientSecret: string) {
    this.appId = appId;
    this.clientSecret = clientSecret;
  }

  webhookHeaders(body: string) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    return {
      'Content-Type': 'application/json',
      'X-Signature-Ed25519': signWebhookResponse(timestamp, body, this.clientSecret),
      'X-Signature-Timestamp': timestamp,
    };
  }

  async getAccessToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.tokenExpiresAt) {
      return this.cachedToken;
    }

    const response = await fetch(AUTH_URL, {
      body: JSON.stringify({
        appId: this.appId,
        clientSecret: this.clientSecret,
      }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`QQ auth failed: ${response.status} ${text}`);
    }

    const data = (await response.json()) as QQAccessTokenResponse;

    this.cachedToken = data.access_token;
    // Refresh 5 minutes before expiration
    this.tokenExpiresAt = Date.now() + (data.expires_in - 300) * 1000;

    return this.cachedToken;
  }

  private async call<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const token = await this.getAccessToken();
    const url = `${API_BASE_URL}${path}`;

    const init: RequestInit = {
      headers: {
        'Authorization': `QQBot ${token}`,
        'Content-Type': 'application/json',
      },
      method,
    };

    if (body && method !== 'GET' && method !== 'DELETE') {
      init.body = JSON.stringify(body);
    }

    const response = await fetch(url, init);

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`QQ API ${method} ${path} failed: ${response.status} ${text}`);
    }

    // Some endpoints return empty response
    const contentType = response.headers.get('content-type');
    if (contentType?.includes('application/json')) {
      return response.json() as Promise<T>;
    }

    return {} as T;
  }

  /**
   * Send message to a QQ group
   */
  async sendGroupMessage(
    groupOpenId: string,
    content: string,
    options?: { eventId?: string; msgId?: string; msgSeq?: number },
  ): Promise<QQSendMessageResponse> {
    const params: QQSendMessageParams = {
      content: this.truncateText(content),
      msg_type: QQ_MSG_TYPE.TEXT,
    };

    if (options?.msgId) {
      params.msg_id = options.msgId;
    }
    if (options?.eventId) {
      params.event_id = options.eventId;
    }
    if (options?.msgSeq !== undefined) {
      params.msg_seq = options.msgSeq;
    }

    return this.call<QQSendMessageResponse>('POST', `/v2/groups/${groupOpenId}/messages`, params);
  }

  /**
   * Send message to a QQ guild channel
   */
  async sendGuildMessage(
    channelId: string,
    content: string,
    options?: { eventId?: string; msgId?: string },
  ): Promise<QQSendMessageResponse> {
    const params: QQSendMessageParams = {
      content: this.truncateText(content),
      msg_type: QQ_MSG_TYPE.TEXT,
    };

    if (options?.msgId) {
      params.msg_id = options.msgId;
    }
    if (options?.eventId) {
      params.event_id = options.eventId;
    }

    return this.call<QQSendMessageResponse>('POST', `/channels/${channelId}/messages`, params);
  }

  /**
   * Send direct message to a user (C2C)
   */
  async sendC2CMessage(
    openId: string,
    content: string,
    options?: { eventId?: string; msgId?: string; msgSeq?: number },
  ): Promise<QQSendMessageResponse> {
    const params: QQSendMessageParams = {
      content: this.truncateText(content),
      msg_type: QQ_MSG_TYPE.TEXT,
    };

    if (options?.msgId) {
      params.msg_id = options.msgId;
    }
    if (options?.eventId) {
      params.event_id = options.eventId;
    }
    if (options?.msgSeq !== undefined) {
      params.msg_seq = options.msgSeq;
    }

    return this.call<QQSendMessageResponse>('POST', `/v2/users/${openId}/messages`, params);
  }

  /**
   * Send direct message in a guild (DMS)
   */
  async sendDmsMessage(
    guildId: string,
    content: string,
    options?: { eventId?: string; msgId?: string },
  ): Promise<QQSendMessageResponse> {
    const params: QQSendMessageParams = {
      content: this.truncateText(content),
      msg_type: QQ_MSG_TYPE.TEXT,
    };

    if (options?.msgId) {
      params.msg_id = options.msgId;
    }
    if (options?.eventId) {
      params.event_id = options.eventId;
    }

    return this.call<QQSendMessageResponse>('POST', `/dms/${guildId}/messages`, params);
  }

  // ==================== Rich media (openplatform) ====================

  /**
   * Upload outbound rich media for a group chat. QQ's openplatform path
   * accepts either a public URL (the server fetches it) or inline bytes;
   * we use URL-only because hosting base64 inline requires a staging
   * bucket that this codebase doesn't have yet. Returns a `file_info`
   * token that must be passed to `sendGroupMedia` to actually deliver
   * the file in chat.
   *
   * @see https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/send-receive/rich-media.html
   */
  async uploadGroupRichMedia(
    groupOpenId: string,
    fileType: 1 | 2 | 3 | 4,
    url: string,
  ): Promise<{ file_info: string; ttl?: number }> {
    return this.call<{ file_info: string; ttl?: number }>(
      'POST',
      `/v2/groups/${groupOpenId}/files`,
      { file_type: fileType, srv_send_msg: false, url },
    );
  }

  /**
   * C2C (direct message to a user) counterpart of `uploadGroupRichMedia`.
   * Same body shape, different route.
   */
  async uploadC2CRichMedia(
    openId: string,
    fileType: 1 | 2 | 3 | 4,
    url: string,
  ): Promise<{ file_info: string; ttl?: number }> {
    return this.call<{ file_info: string; ttl?: number }>('POST', `/v2/users/${openId}/files`, {
      file_type: fileType,
      srv_send_msg: false,
      url,
    });
  }

  /**
   * Send a rich-media message to a group. QQ requires the file to have been
   * uploaded first (see `uploadGroupRichMedia`); media + text content are
   * mutually exclusive on the same message (`msg_type` is either 7 (MEDIA)
   * or 0 (TEXT), not both), so callers send the text leg separately.
   */
  async sendGroupMedia(
    groupOpenId: string,
    fileInfo: string,
    options?: { eventId?: string; msgId?: string; msgSeq?: number },
  ): Promise<QQSendMessageResponse> {
    const params: QQSendMessageParams = {
      content: ' ',
      media: { file_info: fileInfo },
      msg_type: QQ_MSG_TYPE.MEDIA,
    };
    if (options?.msgId) params.msg_id = options.msgId;
    if (options?.eventId) params.event_id = options.eventId;
    if (options?.msgSeq !== undefined) params.msg_seq = options.msgSeq;
    return this.call<QQSendMessageResponse>('POST', `/v2/groups/${groupOpenId}/messages`, params);
  }

  /** C2C counterpart of `sendGroupMedia`. */
  async sendC2CMedia(
    openId: string,
    fileInfo: string,
    options?: { eventId?: string; msgId?: string; msgSeq?: number },
  ): Promise<QQSendMessageResponse> {
    const params: QQSendMessageParams = {
      content: ' ',
      media: { file_info: fileInfo },
      msg_type: QQ_MSG_TYPE.MEDIA,
    };
    if (options?.msgId) params.msg_id = options.msgId;
    if (options?.eventId) params.event_id = options.eventId;
    if (options?.msgSeq !== undefined) params.msg_seq = options.msgSeq;
    return this.call<QQSendMessageResponse>('POST', `/v2/users/${openId}/messages`, params);
  }

  /**
   * Get the WebSocket gateway URL for establishing a persistent connection.
   */
  async getGatewayUrl(): Promise<QQGatewayUrlResponse> {
    return this.call<QQGatewayUrlResponse>('GET', '/gateway');
  }

  /**
   * Get bot information
   */
  async getBotInfo(): Promise<{ avatar: string; id: string; username: string } | null> {
    try {
      const data = await this.call<{ avatar: string; id: string; username: string }>(
        'GET',
        '/users/@me',
      );
      return data;
    } catch {
      return null;
    }
  }

  private truncateText(text: string): string {
    if (text.length > MAX_TEXT_LENGTH) {
      return text.slice(0, MAX_TEXT_LENGTH - 3) + '...';
    }
    return text;
  }
}
