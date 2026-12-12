import type { ChildProcess } from 'node:child_process';

export function forwardSignalsToChild(child: ChildProcess): () => void {
  const onSigint = () => {
    child.kill('SIGINT');
  };
  const onSigterm = () => {
    child.kill('SIGTERM');
  };

  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  return () => {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  };
}
