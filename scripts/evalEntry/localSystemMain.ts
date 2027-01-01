import './stdoutForAnswers';

import { serveLocalSystem } from './localSystem';

// Commands still running write to files in sessions of their own, so they outlive this process.
serveLocalSystem(process.stdin, process.stdout).on('close', () => process.exit(0));
