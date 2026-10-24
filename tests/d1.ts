import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

/** Minimal D1 over node:sqlite, with the real migration. */
export function d1() {
  const db = new DatabaseSync(':memory:')
  const dir = new URL('../migrations/usage/', import.meta.url)
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), 'utf8'))
  class Stmt {
    constructor(readonly sql: string, readonly params: any[] = []) {}
    bind(...params: any[]) { return new Stmt(this.sql, params) }
    async all() { return { results: db.prepare(this.sql).all(...this.params) } }
    async first() { return db.prepare(this.sql).get(...this.params) ?? null }
    async run() { return this.runSync() }
    runSync() { return { meta: { changes: Number(db.prepare(this.sql).run(...this.params).changes) } } }
  }
  const api = {
    prepare: (sql: string) => new Stmt(sql),
    batch: async (stmts: Stmt[]) => {
      db.exec('BEGIN')
      try { const out = stmts.map(s => s.runSync()); db.exec('COMMIT'); return out } catch (e) { db.exec('ROLLBACK'); throw e }
    },
  }
  return { d1: api as unknown as D1Database, rows: (sql: string, ...p: any[]) => db.prepare(sql).all(...p) as any[] }
}
