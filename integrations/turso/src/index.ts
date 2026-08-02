import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type DatabaseConfig,
	type EncryptionOptions,
	resolve,
} from "@tursodatabase/sdk-experimental";
import { connect, type DatabaseOpts } from "@tursodatabase/sync";
import type {
	DatabaseProvider,
	DatabaseProviderContext,
	RawAccess,
} from "rivetkit/db";

// ============================================================================
// Types
// ============================================================================

export type BootstrapStrategy = NonNullable<
	DatabaseOpts["partialSyncExperimental"]
>["bootstrapStrategy"];

export interface TursoDatabaseConfig {
	/**
	 * Maps an actor ID to the name of its Turso Cloud database.
	 * Default: `actor-${actorId}`.
	 */
	databaseName?: (actorId: string) => string;
	/**
	 * Maps a database name to the local path where synced database files are
	 * stored. Default: a file named after the database in the OS temp
	 * directory.
	 */
	localPath?: (databaseName: string) => string;
	/**
	 * Encrypt the database at rest with a key you control. Passed through to
	 * `@tursodatabase/sdk-experimental` when provisioning and to the sync
	 * engine when opening.
	 */
	encryption?: EncryptionOptions;
	/**
	 * Partial sync bootstrap strategy. Controls which pages are fetched when
	 * the local database is first opened. Default: the first 128 KiB of the
	 * database.
	 */
	bootstrapStrategy?: BootstrapStrategy;
	/** Partial sync segment size in bytes. Default: 128 KiB. */
	segmentSize?: number;
	/**
	 * Route writes to the remote server instead of writing locally and
	 * pushing. Default: true. When false, writes stay local until `push()` is
	 * called or the database is closed.
	 */
	remoteWrites?: boolean;
	/** Runs migrations before the actor has started. */
	onMigrate?: (db: TursoAccess) => Promise<void> | void;
}

/**
 * Database client exposed to actors as `c.db`. Extends the standard RivetKit
 * raw access surface with Turso sync controls.
 */
export interface TursoAccess extends RawAccess {
	/** Name of the Turso Cloud database backing this actor. */
	readonly databaseName: string;
	/**
	 * Pulls new changes from the remote database. Returns true when new
	 * changes were applied.
	 */
	pull(): Promise<boolean>;
	/**
	 * Pushes local changes to the remote database. No-op when remote writes
	 * are enabled or nothing changed locally.
	 */
	push(): Promise<void>;
}

/**
 * The subset of `Database` and `Transaction` from `@tursodatabase/sync` that
 * statement execution needs. Statements inside a local transaction must run
 * on the `Transaction` handle because the transaction wrapper holds the
 * database lock for the whole window.
 */
interface SqlSession {
	exec(sql: string): Promise<void>;
	prepare(sql: string): Promise<SqlStatement>;
}

interface SqlStatement {
	readonly reader: boolean;
	all(...bindParameters: unknown[]): Promise<unknown[]>;
	run(...bindParameters: unknown[]): Promise<unknown>;
	close(): void;
}

const DEFAULT_PARTIAL_SYNC_BYTES = 128 * 1024;
const DEFAULT_ENCRYPTION_CIPHER = "aes256gcm";

// ============================================================================
// Public API
// ============================================================================

/**
 * Creates a RivetKit database provider backed by Turso Cloud. Each actor gets
 * its own Turso database, provisioned on first use and opened locally through
 * the Turso sync engine with partial sync enabled.
 *
 * Requires the `TURSO_API_TOKEN`, `TURSO_ORG`, and `TURSO_GROUP` environment
 * variables used by `@tursodatabase/sdk-experimental`.
 */
export function db(
	config: TursoDatabaseConfig = {},
): DatabaseProvider<TursoAccess> {
	return {
		createClient: (ctx: DatabaseProviderContext) => createClient(ctx, config),
		onMigrate: async (client: TursoAccess) => {
			if (config.onMigrate) {
				await client.transaction(async (tx) => {
					await config.onMigrate?.(tx as TursoAccess);
				});
			}
		},
	};
}

// ============================================================================
// Internals
// ============================================================================

async function createClient(
	ctx: DatabaseProviderContext,
	config: TursoDatabaseConfig,
): Promise<TursoAccess> {
	const name = config.databaseName?.(ctx.actorId) ?? `actor-${ctx.actorId}`;
	const resolved: DatabaseConfig = await resolve(name, {
		encryption: config.encryption,
	});
	const remoteWrites = config.remoteWrites !== false;

	const opts: DatabaseOpts = {
		path: config.localPath?.(name) ?? join(tmpdir(), `${name}.db`),
		url: resolved.url,
		authToken: resolved.authToken,
		clientName: `rivetkit-${ctx.actorId}`,
		remoteWritesExperimental: remoteWrites,
		partialSyncExperimental: {
			bootstrapStrategy: config.bootstrapStrategy ?? {
				kind: "prefix",
				length: DEFAULT_PARTIAL_SYNC_BYTES,
			},
			segmentSize: config.segmentSize ?? DEFAULT_PARTIAL_SYNC_BYTES,
		},
	};
	if (resolved.remoteEncryptionKey) {
		opts.remoteEncryption = {
			key: resolved.remoteEncryptionKey,
			cipher: config.encryption?.cipher ?? DEFAULT_ENCRYPTION_CIPHER,
		};
	}

	const database = await connect(opts);
	await database.pull();

	let closed = false;
	const ensureOpen = () => {
		if (closed) {
			throw new Error(
				"Database is closed. This usually means a background timer (setInterval, setTimeout) or a stray promise is still running after the actor stopped. Use c.abortSignal to clean up timers before the actor shuts down.",
			);
		}
	};

	// The sync engine tracks unpushed local changes, including writes made
	// through reader-shaped statements such as INSERT ... RETURNING, so the
	// change counter is the source of truth for whether a push is needed.
	const pushIfDirty = async () => {
		const stats = await database.stats();
		if (stats.cdcOperations === 0) return;
		await database.push();
	};

	const executeOn = async <TRow extends Record<string, unknown>>(
		session: SqlSession,
		query: string,
		args: unknown[],
	): Promise<TRow[]> => {
		ensureOpen();
		const start = performance.now();
		try {
			if (hasMultipleStatements(query)) {
				await session.exec(query);
				return [];
			}

			const stmt = await session.prepare(query);
			try {
				if (stmt.reader) {
					return (await stmt.all(...args)) as TRow[];
				}
				await stmt.run(...args);
				return [];
			} finally {
				stmt.close();
			}
		} finally {
			const durationMs = performance.now() - start;
			ctx.metrics?.trackSql(query, durationMs);
			ctx.log?.debug({
				msg: "sql query",
				query: query.slice(0, 120),
				durationMs,
			});
		}
	};

	const createAccess = (
		session: SqlSession,
		transactionScoped: boolean,
	): TursoAccess => ({
		databaseName: name,
		execute: <TRow extends Record<string, unknown> = Record<string, unknown>>(
			query: string,
			...args: unknown[]
		) => executeOn<TRow>(session, query, args),
		transaction: async <T>(
			callback: (tx: RawAccess) => Promise<T> | T,
			options?: { timeout?: number },
		): Promise<T> => {
			ensureOpen();
			if (transactionScoped) {
				throw new Error(
					"Nested transactions are not supported by the Turso database provider",
				);
			}
			if (options?.timeout !== undefined) {
				throw new Error(
					"Transaction timeouts are not supported by the Turso database provider",
				);
			}
			if (remoteWrites) {
				// transactionAsync does not support remote writes yet, so remote
				// transactions go through the legacy wrapper, which routes every
				// statement in the window to the remote server.
				const wrapped = database.transaction(async (): Promise<T> => {
					return await callback(createAccess(session, true));
				});
				return await wrapped();
			}
			// Local transactions own the connection for the whole window, so
			// every statement inside the callback must run on the Transaction
			// handle. Statements on the database itself would deadlock.
			const wrapped = database.transactionAsync(
				async (txn): Promise<T> => {
					return await callback(createAccess(txn, true));
				},
			);
			return await wrapped();
		},
		pull: () => {
			ensureOpen();
			return database.pull();
		},
		push: async () => {
			ensureOpen();
			if (remoteWrites) return;
			await pushIfDirty();
		},
		close: async () => {
			if (closed) return;
			try {
				if (!remoteWrites) {
					await pushIfDirty();
				}
			} finally {
				closed = true;
				await database.close();
			}
		},
	});

	return createAccess(database, false);
}

function hasMultipleStatements(query: string): boolean {
	const trimmed = query.trim().replace(/;+$/, "").trimEnd();
	return trimmed.includes(";");
}
