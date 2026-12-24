import { toast } from '@lobehub/ui';
import { t } from 'i18next';
import { useRef, useState } from 'react';

import { getImageUrl, ImageType } from './useScreenshot';

export const useImgToClipboard = ({
  id = '#preview',
  width,
}: { id?: string; width?: number } = {}) => {
  const [loading, setLoading] = useState(false);
  const copying = useRef(false);

  const handleCopy = async () => {
    if (copying.current) return;
    copying.current = true;
    setLoading(true);
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        throw new Error('Image clipboard unavailable');
      }

      const png = getImageUrl({ id, imageType: ImageType.PNG, width }).then(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error('Failed to read image');
        return response.blob();
      });

      // Start the write during the click. Even a synchronous rejection can leave the capture running.
      const write = async () =>
        navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      await Promise.all([png, write()]);
      toast.success(t('copySuccess', { ns: 'common' }));
    } catch (error) {
      console.error('Failed to copy image', error);
      toast.error(t('copyFail', { ns: 'common' }));
    } finally {
      copying.current = false;
      setLoading(false);
    }
  };

  return {
    loading,
    onCopy: handleCopy,
  };
};
