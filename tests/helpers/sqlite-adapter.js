export function sqliteAdapter(db) {
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        run() {
          if (/\bRETURNING\b/iu.test(sql)) {
            const results = statement.all(...values);
            return { results, meta: { changes: results.length } };
          }
          return { meta: { changes: Number(statement.run(...values).changes) } }; },
        async first() { return statement.get(...values) ?? null; },
        async all() { return { results: statement.all(...values) }; },
      };
    },
    async batch(statements) {
      db.exec("BEGIN");
      try { const results = []; for (const statement of statements) results.push(statement.run()); db.exec("COMMIT"); return results; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
}
