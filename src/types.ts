export interface RalphLoopOptions {
  prompt: string;
  runs: number;
  projectDir: string;
  logsDir: string;
  agent: string;
  permissionMode: string;
  sharedContext: boolean;
  retryBaseSeconds: number;
  retryCapSeconds: number;
  processTimeoutSeconds: number;
  noOutputTimeoutSeconds: number;
  heartbeatSeconds: number;
  countdownSeconds: number;
  maxAttemptsPerRound: number;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  stdoutFile: string;
  stderrFile: string;
  sessionId: string | null;
}

export interface RoundResult {
  success: boolean;
  reason: string;
  attemptsUsed: number;
}
