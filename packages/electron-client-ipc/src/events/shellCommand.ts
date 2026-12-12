export interface ShellCommandSettledPayload {
  exitCode: number | null;
  shellId: string;
  signal: string | null;
}

export interface ShellCommandBroadcastEvents {
  shellCommandSettled: (payload: ShellCommandSettledPayload) => void;
}
