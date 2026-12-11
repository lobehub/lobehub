import { ActionIcon } from '@lobehub/ui';
import { Check, Copy } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';

import { loadCanvasAddon } from '../addons/load';
import { normalizeCodeText } from '../codeText';
import { copyText } from '../copyText';
import type { CanvasView } from '../element';

const CodeBlock = memo<{ code: string; filename?: string; language?: string }>(
  ({ code, filename, language }) => {
    const [html, setHtml] = useState<string>();
    const [copied, setCopied] = useState(false);

    useEffect(() => {
      let live = true;
      setHtml(undefined);
      loadCanvasAddon('highlight')
        .then((addon) => addon.highlight(code, language))
        .then((next) => {
          if (live) setHtml(next);
        })
        .catch((error) => console.error('[lobe-canvas] code highlighting failed', error));
      return () => {
        live = false;
      };
    }, [code, language]);

    useEffect(() => {
      if (!copied) return;
      const timer = setTimeout(() => setCopied(false), 2000);
      return () => clearTimeout(timer);
    }, [copied]);

    const handleCopy = useCallback(async () => {
      await copyText(code);
      setCopied(true);
    }, [code]);

    return (
      <div data-lobe-canvas-code="">
        <div data-lobe-canvas-code-header="">
          <span>{filename || language || 'text'}</span>
          <ActionIcon
            glass
            active={copied}
            icon={copied ? Check : Copy}
            size={'small'}
            title={'Copy'}
            onClick={handleCopy}
          />
        </div>
        {html ? (
          <div dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <pre>
            <code>{code}</code>
          </pre>
        )}
      </div>
    );
  },
);

CodeBlock.displayName = 'CanvasCodeBlock';

export const codeViews: Record<string, CanvasView> = {
  'lobe-code': ({ props, text }) => (
    <CodeBlock code={normalizeCodeText(text)} filename={props.filename} language={props.language} />
  ),
};
