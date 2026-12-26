'use client';

import { defineFixtures, variants } from './_helpers';

const files = [
  {
    fetchUrl: 'https://example.com/files/weekly-report.pdf',
    name: 'weekly-report.pdf',
    type: 'file',
  },
  { mimeType: 'text/csv', name: 'signups.csv', type: 'file' },
];

export default defineFixtures({
  identifier: 'lobe-message',
  fixtures: {
    sendMessage: variants([
      {
        args: {
          attachments: files,
          channelId: 'oc_c07a6f73d01cba1b0bfd18c53b251871',
          content: 'Weekly report is ready.\n\n- **Signups** up 12%\n- **Churn** flat',
          platform: 'feishu',
        },
        label: 'Text and files',
        pluginState: { messageId: 'om_1' },
      },
      {
        args: {
          attachments: files,
          channelId: 'C0123456',
          content: 'Here are the two files you asked for.',
          platform: 'slack',
          replyTo: 'om_0',
        },
        label: 'Reply, one file refused',
        pluginState: {
          attachmentFailures: [
            {
              detail: 'file_too_large',
              name: 'signups.csv',
              reason: 'upload-failed',
              type: 'file',
            },
          ],
          messageId: 'om_2',
        },
      },
    ]),
  },
});
