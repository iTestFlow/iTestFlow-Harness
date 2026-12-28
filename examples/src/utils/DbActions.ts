import { attach, eligible, own, reportValue, safeText, sensitivity } from './Evidence.js';
import { test, type TestInfo } from '@playwright/test';
import * as sql from 'mssql';
import { loggingDefaults } from '../config/logging.js';
import { Logger } from './Logger.js';

/** Connection settings for one SQL Server database. The password never appears in any log or attachment. */
export interface DBConnectionConfig {
  /** Optional display name used in step titles and console summaries (e.g. 'ordersDb'). */
  name?: string;
  /** Host name or IP. 'HOST\\INSTANCE' also works (requires the SQL Browser service; leave `port` unset then). */
  server: string;
  /** TCP port; the driver defaults to 1433 when omitted. */
  port?: number;
  database: string;
  user: string;
  password: string;
  /** TLS encryption. Defaults to true (the tedious >=16 driver default). */
  encrypt?: boolean;
  /**
   * Defaults to true — deviates from the driver default because this is test tooling
   * usually aimed at internal servers with self-signed certificates. Set false to harden.
   */
  trustServerCertificate?: boolean;
  /** Milliseconds to wait for the connection; default 15000. */
  connectionTimeout?: number;
  /** Milliseconds to wait for each query; default 15000. */
  requestTimeout?: number;
  /** Escape hatch merged last into the mssql `options` object (e.g. instanceName, cryptoCredentialsDetails). */
  options?: Record<string, unknown>;
}

export interface DBActionsOptions {
  /** Override routine operation logging for this instance. */
  consoleLogs?: boolean;
  /** Max characters of any attached payload before truncation. Default 50000. */
  maxBodyLength?: number;
}

/** Pass { type, value } as a param to force an explicit sql type (e.g. { type: sql.DateTime2, value: d }). */
export interface DBTypedParam {
  type: sql.ISqlType | (() => sql.ISqlType);
  value: unknown;
}

export type DBParams = Record<string, unknown | DBTypedParam>;

export interface DBQueryResult<T = Record<string, unknown>> {
  /** Rows of the first recordset; [] for non-SELECT statements. */
  rows: T[];
  /** All recordsets, for multi-statement batches (plain arrays, driver metadata stripped). */
  recordsets: T[][];
  /** Rows affected per statement — the useful signal for INSERT/UPDATE/DELETE. */
  rowsAffected: number[];
}

interface DbQueryLog {
  /** ISO timestamp captured when the operation started. */
  timestamp: string;
  operation: 'QUERY' | 'CONNECT' | 'CLOSE';
  /** Display label: config.name when set, otherwise 'server:port/database'. */
  db: string;
  server: string;
  database: string;
  sql?: string;
  params?: Record<string, unknown>;
  /** null when the operation failed before producing a result. */
  rowCount: number | null;
  rowsAffected?: number[];
  recordsetCount?: number;
  rows?: unknown;
  durationMs: number;
  error?: { message: string; code?: string; phase: 'connect' | 'query' | 'close' };
}

function sqlEvidence(text: string): string {
  if (text.length > 50000) return '<SQL omitted: evidence limit>';
  if (sensitivity() === 'off') return text;
  if (/--|\/\*|["\x60]/.test(text)) return '<SQL omitted: unsupported quoting or comments>';
  const statement = text.replace(/'(?:''|[^'])*'/g, "'***'").replace(/\b(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/gi, '***');
  return statement.replaceAll("'***'", '').includes("'") ? '<SQL omitted: incomplete literal>' : safeText(statement, sensitivity(), [], 'sql');
}

/**
 * Logging facade over an mssql ConnectionPool — the database sibling of ApiActions.
 *
 * Every query becomes a test step with `Query details` / `Query results`
 * attachments nested inside it, visible in the Allure and HTML reports alike.
 * The lazy connect gets its own `DB CONNECT` step (nested in the first query's
 * step, or top-level when `connect()` is called explicitly).
 *
 * Attachments must be created via `test.info().attach()` from inside the step
 * body — allure-playwright nests those in the step, whereas `step.attach()`
 * ends up outside the step in the Allure report.
 *
 * Reporting is strictly best-effort: no logging failure can alter the outcome
 * of the query itself, and everything works (minus attachments) outside a
 * running test, e.g. in global setup.
 *
 * One instance = one database; create several instances (each with its own
 * pool) to talk to several databases in the same scenario. `query()` connects
 * lazily and the pool is reused across queries; call `close()` in teardown.
 * Note: `GO` batch separators are client-side syntax (SSMS/sqlcmd) and are not
 * supported by the driver — use `;`-separated statements instead.
 */
export class DbActions {
  private readonly maxBodyLength: number;
  private pool?: sql.ConnectionPool;
  private connecting?: Promise<sql.ConnectionPool>;

  constructor(private readonly config: DBConnectionConfig, private readonly options: DBActionsOptions = {}) {
    this.maxBodyLength = options.maxBodyLength ?? 50_000;
  }

  /**
   * Runs a (parameterized) T-SQL batch and logs it as a report step with attachments.
   * Params are bound via request.input() (injection-safe): plain values get their type
   * inferred, or pass { type, value } to force one. Works for SELECT and DML alike.
   */
  async query<T = Record<string, unknown>>(queryText: string, params?: DBParams): Promise<DBQueryResult<T>> {
    const owner = this.currentTestInfo();
    if (!owner) return this.executeQuery<T>(queryText, params, undefined);
    return this.dispatch(owner, `DB QUERY ${this.label(true)}${this.stepTitle(queryText)}`,
      () => this.executeQuery<T>(queryText, params, owner));
  }

  /** Eagerly opens the pool as its own top-level step (optional — query() connects lazily). */
  async connect(): Promise<void> {
    await this.getPool();
  }

  /** Closes the pool if open; safe no-op when never connected. Call from afterAll/teardown. */
  async close(): Promise<void> {
    const owner = this.currentTestInfo();
    const pending = this.connecting;
    this.connecting = undefined;
    const pool = this.pool ?? (pending ? await pending.catch(() => undefined) : undefined);
    this.pool = undefined;
    if (!pool) return;

    return this.dispatch(owner, owner && this.owns(owner) ? `DB CLOSE ${this.label()}` : 'DB CLOSE', async () => {
      const timestamp = new Date().toISOString();
      const start = Date.now();
      let failure: { cause: unknown } | undefined;
      try {
        await pool.close();
      } catch (err) {
        failure = { cause: err };
      }
      if (!owner || this.owns(owner)) {
        const entry = this.baseEntry('CLOSE', timestamp, Date.now() - start);
        if (failure) entry.error = this.toErrorInfo(failure.cause, owner, 'close');
        await this.report(entry, owner);
      }
      if (failure) throw failure.cause;
    });
  }

  /** Routes an operation through a named `test.step` when inside a test; runs it plainly otherwise. */
  private async dispatch<R>(owner: TestInfo | undefined, title: string, fn: () => Promise<R>): Promise<R> {
    if (!owner || owner !== this.currentTestInfo()) return fn();
    let work: Promise<R> | undefined;
    const once = () => work ??= fn();
    try {
      // The alias and SQL are already protected separately. Keep parameter references intact.
      await test.step(title, async () => { await once(); });
    } catch { /* Return or throw the original outcome even if the reporter failed. */ }
    return once();
  }

  /** Runs the query, measures duration, builds the log entry, reports it, then returns the result or rethrows. */
  private async executeQuery<T>(queryText: string, params: DBParams | undefined, owner: TestInfo | undefined): Promise<DBQueryResult<T>> {
    const timestamp = new Date().toISOString();
    const start = Date.now();
    let result: sql.IResult<T> | undefined;
    let failure: { cause: unknown } | undefined;
    let phase: 'connect' | 'query' = 'connect';

    try {
      const pool = await this.getPool();
      phase = 'query';
      const request = pool.request();
      this.bindParams(request, params);
      result = await request.query<T>(queryText);
    } catch (err) {
      failure = { cause: err };
    }
    const durationMs = Date.now() - start;

    const business = result && {
      rows: [...(result.recordset ?? [])],
      recordsets: (result.recordsets as T[][]).map(rs => [...rs]),
      rowsAffected: result.rowsAffected,
    };
    if (!owner || this.owns(owner)) {
      const entry = this.baseEntry('QUERY', timestamp, durationMs);
      if (business) entry.rowCount = business.rows.length;
      const known: string[] = [];
      if (owner) {
        try {
          entry.sql = sqlEvidence(queryText);
          entry.params = reportValue(params, sensitivity(), known) as DbQueryLog['params'];
          if (business) {
            entry.rowsAffected = reportValue(business.rowsAffected) as number[];
            entry.recordsetCount = business.recordsets.length;
            entry.rows = reportValue(business.recordsets.length > 1 ? business.recordsets : business.rows, sensitivity(), known);
          }
        } catch { entry.rows = '<results unavailable>'; }
      }
      if (failure) entry.error = this.toErrorInfo(failure.cause, owner, phase, known);

      await this.report(entry, owner);
    }

    if (failure) throw failure.cause;
    if (!business) throw new Error(`DB query failed without a result: ${this.stepTitle(queryText)}`);
    return business;
  }

  /** Lazy singleton pool: returns the live pool, awaits an in-flight connect, or starts one. */
  private getPool(): Promise<sql.ConnectionPool> {
    if (this.pool?.connected) return Promise.resolve(this.pool);
    if (!this.connecting) {
      this.connecting = this.openPool().catch(err => {
        this.connecting = undefined;
        throw err;
      });
    }
    return this.connecting;
  }

  /** Opens the pool inside its own 'DB CONNECT' step and reports the outcome. */
  private async openPool(): Promise<sql.ConnectionPool> {
    const owner = this.currentTestInfo();
    return this.dispatch(owner, `DB CONNECT ${this.label()}`, async () => {
      const timestamp = new Date().toISOString();
      const start = Date.now();
      let pool: sql.ConnectionPool | undefined;
      let failure: { cause: unknown } | undefined;
      try {
        pool = await new sql.ConnectionPool(this.toMssqlConfig()).connect();
      } catch (err) {
        failure = { cause: err };
      }
      if (!owner || this.owns(owner)) {
        const entry = this.baseEntry('CONNECT', timestamp, Date.now() - start);
        if (failure) entry.error = this.toErrorInfo(failure.cause, owner, 'connect');
        await this.report(entry, owner);
      }

      if (failure) throw failure.cause;
      if (!pool) throw new Error(`DB connect failed: ${this.serverLabel()}/${this.config.database}`);
      this.pool = pool;
      return pool;
    });
  }

  /** Maps DBConnectionConfig to the mssql config object. */
  private toMssqlConfig(): sql.config {
    return {
      server: this.config.server,
      port: this.config.port,
      database: this.config.database,
      user: this.config.user,
      password: this.config.password,
      connectionTimeout: this.config.connectionTimeout ?? 15_000,
      requestTimeout: this.config.requestTimeout ?? 15_000,
      options: {
        encrypt: this.config.encrypt ?? true,
        trustServerCertificate: this.config.trustServerCertificate ?? true,
        enableArithAbort: true,
        ...this.config.options,
      },
    };
  }

  /** Binds params via request.input(); unwraps DBTypedParam; coerces undefined → null (type inference throws on undefined). */
  private bindParams(request: sql.Request, params?: DBParams): void {
    for (const [name, raw] of Object.entries(params ?? {})) {
      if (raw !== null && typeof raw === 'object' && 'type' in raw && 'value' in raw) {
        const typed = raw as DBTypedParam;
        request.input(name, typed.type as sql.ISqlType, typed.value ?? null);
      } else {
        request.input(name, raw ?? null);
      }
    }
  }

  /** Best-effort reporting — must never throw, so it can never mask the operation's own outcome. */
  private async report(entry: DbQueryLog, owner: TestInfo | undefined): Promise<void> {
    if (owner && !this.owns(owner)) return;
    const operation = entry.operation[0] + entry.operation.slice(1).toLowerCase();
    const databaseLabel = entry.db;
    const timing = databaseLabel ? `(${databaseLabel}, ${entry.durationMs} ms)` : `(${entry.durationMs} ms)`;
    try {
      if (entry.error) {
        // CONNECT owns the console error even when its failure also reaches a waiting query.
        if (entry.operation !== 'QUERY' || entry.error.phase !== 'connect') {
          const code = entry.error.code ? `: ${entry.error.code}` : '';
          Logger.error('DB', `${operation} failed${code} ${timing}`);
        }
      } else if (this.shouldConsoleLog()) {
        const outcome = entry.rowCount === null ? 'succeeded' : `returned ${entry.rowCount} ${entry.rowCount === 1 ? 'row' : 'rows'}`;
        Logger.info('DB', `${operation} ${outcome} ${timing}`);
      }

      if (!owner) return;
      if (entry.operation === 'QUERY') {
        await this.attachJson(owner, 'Query details', {
          timestamp: entry.timestamp,
          db: entry.db,
          server: entry.server,
          database: entry.database,
          sql: entry.sql,
          params: entry.params,
        });
        if (entry.rowCount !== null) {
          await this.attachJson(owner, 'Query results', {
            durationMs: entry.durationMs,
            rowCount: entry.rowCount,
            rowsAffected: entry.rowsAffected,
            recordsetCount: entry.recordsetCount,
            rows: entry.rows,
          });
        } else {
          await this.attachJson(owner, 'Query error', {
            durationMs: entry.durationMs,
            phase: entry.error?.phase,
            error: entry.error,
          });
        }
      } else if (entry.operation === 'CONNECT') {
        if (!entry.error) {
          await this.attachJson(owner, 'Connection details', {
            timestamp: entry.timestamp,
            server: entry.server,
            database: entry.database,
            user: this.connectionField('user'),
            durationMs: entry.durationMs,
          });
        } else {
          await this.attachJson(owner, 'Connection error', { durationMs: entry.durationMs, error: entry.error });
        }
      } else {
        if (!entry.error) {
          await this.attachJson(owner, 'Close details', { timestamp: entry.timestamp, durationMs: entry.durationMs });
        } else {
          await this.attachJson(owner, 'Close error', { durationMs: entry.durationMs, error: entry.error });
        }
      }
    } catch {
      Logger.warn('DB', `Could not attach ${operation} details to the report`);
    }
  }

  /** Attaches a payload as pretty-printed JSON to the current step (text/plain when truncated). */
  private owns(owner: TestInfo | undefined): owner is TestInfo {
    return !!owner && owner === this.currentTestInfo() && eligible(owner);
  }

  private async attachJson(owner: TestInfo, name: string, payload: unknown): Promise<void> {
    if (this.owns(owner)) await attach(owner, name, payload, this.maxBodyLength);
  }

  private shouldConsoleLog(): boolean {
    if (this.options.consoleLogs !== undefined) return this.options.consoleLogs;
    if (process.env.DB_CONSOLE_LOGS) return process.env.DB_CONSOLE_LOGS === 'true';
    return Boolean(this.currentTestInfo()?.project.metadata?.dbConsoleLogs ?? loggingDefaults.db);
  }

  /** Common fields shared by every log entry. */
  private baseEntry(operation: DbQueryLog['operation'], timestamp: string, durationMs: number): DbQueryLog {
    return {
      timestamp,
      operation,
      db: this.label(),
      server: this.connectionField('server'),
      database: this.connectionField('database'),
      rowCount: null,
      durationMs,
    };
  }

  private toErrorInfo(failure: unknown, owner: TestInfo | undefined, phase: 'connect' | 'query' | 'close', echoes: string[] = []): NonNullable<DbQueryLog['error']> {
    const code = own(failure, 'code');
    if (!this.owns(owner)) return {phase, message: '', code: typeof code === 'string' && /^E[A-Z_]{2,24}$/.test(code) ? code : undefined};
    const message = typeof failure === 'string' ? failure : own(failure, 'message');
    const known = ['password','server','user','database'].map(key => own(this.config, key)).filter((item): item is string => typeof item === 'string').concat(echoes);
    return {
      message: typeof message === 'string' ? safeText(message, sensitivity(), known) : '<driver message unavailable>',
      code: typeof code === 'string' ? safeText(code, sensitivity(), known) : undefined,
      phase,
    };
  }

  /** Display label for steps: config.name when set, otherwise 'server:port/database'. */
  private label(asPrefix = false): string {
    const name = own(this.config, 'name');
    const label = typeof name === 'string' && name ? safeText(name) : 'database';
    return asPrefix ? (name ? '[' + label + '] ' : '') : label;
  }

  private connectionField(key: 'user' | 'server' | 'database'): string {
    const value = own(this.config, key);
    return sensitivity() === 'off' && typeof value === 'string' ? safeText(value) : '***';
  }

  private serverLabel(): string {
    return `${this.config.server}${this.config.port ? `:${this.config.port}` : ''}`;
  }

  /** Collapses whitespace and caps the query text for use in step titles. */
  private stepTitle(queryText: string): string {
    const collapsed = sqlEvidence(queryText).replace(/\s+/g, ' ').trim();
    return collapsed.length > 80 ? `${collapsed.slice(0, 80)}…` : collapsed;
  }

  /** Returns the active TestInfo, or undefined when not inside a running test (test.info() throws there). */
  private currentTestInfo(): TestInfo | undefined {
    try {
      return test.info();
    } catch {
      return undefined;
    }
  }
}
