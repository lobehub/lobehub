import { type ChatMessageError } from '@lobechat/types';
import { Skeleton } from '@lobehub/ui';
import { type ReactNode } from 'react';

import {
  getOllamaErrorMessage,
  getUnresolvedOllamaModel,
} from '@/features/Conversation/Error/OllamaBizError/parseOllamaError';
import dynamic from '@/libs/next/dynamic';

import Container from './Container';

const loading = () => <Skeleton style={{ width: 400 }} />;

const OllamaSetupGuide = dynamic(() => import('@/features/OllamaSetupGuide'), {
  loading,
  ssr: false,
});

const InvalidModel = dynamic(() => import('@/features/OllamaModelDownloader'), {
  loading,
  ssr: false,
});

const CheckError = ({
  defaultError,
  error,
  setError,
}: {
  defaultError: ReactNode;
  error?: ChatMessageError;
  setError: (error?: ChatMessageError) => void;
}) => {
  if (error?.type === 'OllamaServiceUnavailable') return <OllamaSetupGuide />;

  // error of not pull the model
  const unresolvedModel = getUnresolvedOllamaModel(error);

  if (unresolvedModel) {
    return (
      <Container setError={setError}>
        <InvalidModel model={unresolvedModel} />
      </Container>
    );
  }

  // error of not enable model or not set the CORS rules
  const errorMessage = getOllamaErrorMessage(error);
  if (
    error?.type === 'OllamaCorsError' ||
    /failed to fetch|fetch failed/i.test(errorMessage ?? '')
  ) {
    return (
      <Container setError={setError}>
        <OllamaSetupGuide corsOnly />
      </Container>
    );
  }

  return defaultError;
};

export default CheckError;
