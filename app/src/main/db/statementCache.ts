import type { DatabaseConnection } from './connection'

const LIMIT = 128
type Prepared = ReturnType<DatabaseConnection['prepare']>
const statements = new WeakMap<DatabaseConnection, Map<string, Prepared>>()

/** Only cache ordinary DML; never cache schema, PRAGMA, or transaction-control statements. */
export function prepareCached(database: DatabaseConnection, sql: string): Prepared {
  if (!/^\s*(SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(sql)) {
    // DDL or an unusual command can invalidate prepared statements. Plain transaction
    // control does not change the schema and may keep the cache across batches.
    if (!/^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql)) clearStatementCache(database)
    return database.prepare(sql)
  }
  let cache = statements.get(database)
  if (!cache) {
    cache = new Map()
    statements.set(database, cache)
  }
  const existing = cache.get(sql)
  if (existing) {
    cache.delete(sql)
    cache.set(sql, existing)
    return existing
  }
  const statement = database.prepare(sql)
  cache.set(sql, statement)
  if (cache.size > LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return statement
}

/** Clear only this connection. Restore/new connections never share statements. */
export function clearStatementCache(database: DatabaseConnection): void {
  statements.delete(database)
}
