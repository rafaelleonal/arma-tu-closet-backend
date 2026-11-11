import { Injectable } from '@nestjs/common';

/**
 * Closed list of log fields. Bodies, images, prompts, suggestions, IPs, tokens
 * and user identifiers have no field here, so they cannot be logged by accident.
 */
export interface RequestLogEntry {
  route: string;
  status: number;
  durationMs: number;
  appVersion: string;
  errorCode?: string;
}

export interface TaskLogEntry {
  task: string;
  counts: Record<string, number>;
}

export interface AiCallLogEntry {
  function: string;
  provider: string;
  /** The configured model slug. Not personal data. */
  model?: string;
  outcome: 'ok' | 'declined' | 'invalid_output' | 'timeout' | 'failed';
  durationMs: number;
  /** HTTP status the provider answered with, when it refused the call. */
  providerStatus?: number;
  inputTokens?: number;
  outputTokens?: number;
}

const STACK_FRAME = /^\s*at /;
const MAX_STACK_FRAMES = 8;

/**
 * An error message can carry request content (the AI SDK's `APICallError`
 * keeps `requestBodyValues`), so only the class name and code locations are kept.
 */
export function describeError(error: unknown): {
  errorName: string;
  frames: string[];
} {
  if (!(error instanceof Error)) return { errorName: typeof error, frames: [] };
  const frames = (error.stack ?? '')
    .split('\n')
    .filter((line) => STACK_FRAME.test(line))
    .slice(0, MAX_STACK_FRAMES)
    .map((line) => line.trim());
  return { errorName: error.name, frames };
}

@Injectable()
export class SafeLogger {
  request(entry: RequestLogEntry): void {
    const severity = entry.status >= 500 ? 'ERROR' : 'INFO';
    this.write({ severity, type: 'request', ...entry });
  }

  task(entry: TaskLogEntry): void {
    this.write({ severity: 'INFO', type: 'task', ...entry });
  }

  /** Provider status and token counts only: never the prompt or the answer. */
  aiCall(entry: AiCallLogEntry): void {
    const severity = entry.outcome === 'ok' ? 'INFO' : 'WARNING';
    this.write({ severity, type: 'ai_call', ...entry });
  }

  error(errorCode: string, error: unknown): void {
    this.write({
      severity: 'ERROR',
      type: 'error',
      errorCode,
      ...describeError(error),
    });
  }

  private write(line: Record<string, unknown>): void {
    process.stdout.write(`${JSON.stringify(line)}\n`);
  }
}
