const { Sequelize } = require('sequelize')

/**
 * Widens every column that the models declare as TEXT but an existing database still has as varchar.
 * Postgres enforces varchar(255), and titles, paths and feed URLs exceed it. Values are kept as they are.
 *
 * Postgres refuses to change the type of a column named in a trigger's UPDATE OF list, so those triggers are
 * dropped and recreated from their stored definitions in the same transaction.
 */
module.exports = {
  id: 'fork-pg-0005-free-text-columns',
  phase: 'after',
  description: 'free text and URL columns are text',
  async run({ sequelize, adapter, logger }) {
    for (const model of Object.values(sequelize.models)) {
      const table = model.getTableName()
      const columns = []
      for (const [attribute, definition] of Object.entries(model.rawAttributes)) {
        const column = definition.field || attribute
        if (definition.type.key === 'TEXT' && (await adapter.columnType(table, column)) === 'character varying') columns.push(column)
      }
      if (!columns.length) continue

      logger.info(`[fork-pg-0005-free-text-columns] Widening ${table} (${columns.join(', ')}) to text`)
      await sequelize.transaction(async (transaction) => {
        const triggers = await sequelize.query(
          `SELECT DISTINCT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition
           FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(t.tgattr)
           WHERE NOT t.tgisinternal AND n.nspname = current_schema() AND lower(c.relname) = lower(:table) AND lower(a.attname) IN (:columns)`,
          { replacements: { table, columns: columns.map((column) => column.toLowerCase()) }, type: Sequelize.QueryTypes.SELECT, transaction }
        )
        for (const trigger of triggers) await sequelize.query(`DROP TRIGGER ${trigger.name} ON ${table}`, { transaction })
        await sequelize.query(`ALTER TABLE ${table} ${columns.map((column) => `ALTER COLUMN ${column} TYPE text`).join(', ')}`, { transaction })
        for (const trigger of triggers) await sequelize.query(trigger.definition, { transaction })
      })
    }
  }
}
