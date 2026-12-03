/**
 * Structured logger: human-readable console output + JSON Lines file per run.
 * Every pipeline run writes output/<project>/logs/<runId>.jsonl so failures
 * can be inspected after a cloud session has ended (if output is preserved)
 * and so Quality Control can scan for render errors.
 */
import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogRecord {
  ts: string;
  level: LogLevel;
  scope: string;
  msg: string;
  data?: Record<string, unknown>;
}

export class Logger {
  private fileStream?: fs.WriteStream;
  /** Number of error records written through this logger instance (used for per-shot error accounting). */
  errors = 0;
  constructor(
    private readonly scope: string,
    private readonly sink: { file?: string; minLevel?: LogLevel; quiet?: boolean; parent?: Logger } = {},
  ) {
    if (sink.file && !sink.parent) {
      fs.mkdirSync(path.dirname(sink.file), { recursive: true });
      this.fileStream = fs.createWriteStream(sink.file, { flags: 'a' });
    }
  }

  child(scope: string): Logger {
    const root = this.sink.parent ?? this;
    return new Logger(`${this.scope}:${scope}`, { ...this.sink, parent: root });
  }

  get file(): string | undefined {
    return this.sink.file;
  }

  private write(rec: LogRecord) {
    if (rec.level === 'error') this.errors++;
    const root = this.sink.parent ?? this;
    root.fileStream?.write(JSON.stringify(rec) + '\n');
    const min = ORDER[this.sink.minLevel ?? (process.env.FAE_LOG_LEVEL as LogLevel) ?? 'info'] ?? 20;
    if (this.sink.quiet || ORDER[rec.level] < min) return;
    const color = { debug: '\x1b[90m', info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' }[rec.level];
    const extra = rec.data && Object.keys(rec.data).length ? ' ' + JSON.stringify(rec.data) : '';
    const line = `${color}${rec.level.toUpperCase().padEnd(5)}\x1b[0m \x1b[90m${rec.scope}\x1b[0m ${rec.msg}${extra}`;
    (rec.level === 'error' ? process.stderr : process.stdout).write(line + '\n');
  }

  log(level: LogLevel, msg: string, data?: Record<string, unknown>) {
    this.write({ ts: new Date().toISOString(), level, scope: this.scope, msg, data });
  }
  debug(msg: string, data?: Record<string, unknown>) {
    this.log('debug', msg, data);
  }
  info(msg: string, data?: Record<string, unknown>) {
    this.log('info', msg, data);
  }
  warn(msg: string, data?: Record<string, unknown>) {
    this.log('warn', msg, data);
  }
  error(msg: string, data?: Record<string, unknown>) {
    this.log('error', msg, data);
  }

  async close(): Promise<void> {
    if (!this.fileStream) return;
    await new Promise<void>((resolve) => this.fileStream!.end(resolve));
  }
}

export function readLog(file: string): LogRecord[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogRecord);
}
