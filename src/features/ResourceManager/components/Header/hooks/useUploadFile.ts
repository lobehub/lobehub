import { type ChangeEvent, useCallback, useRef } from 'react';

interface UseUploadFileOptions {
  onUpload: (files: File[]) => Promise<void> | void;
}

const useUploadFile = ({ onUpload }: UseUploadFileOptions) => {
  const fileUploadInputRef = useRef<HTMLInputElement>(null);

  const handleOpenFileUpload = useCallback(() => {
    fileUploadInputRef.current?.click();
  }, []);

  const handleFileUpload = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files ? [...event.target.files] : [];
      event.target.value = '';
      if (files.length === 0) return;

      await onUpload(files);
    },
    [onUpload],
  );

  return {
    fileUploadInputRef,
    handleFileUpload,
    handleOpenFileUpload,
  };
};

export default useUploadFile;
