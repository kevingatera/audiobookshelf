/**
 * Adds model columns that an existing database lacks. Released migrations are skipped on Postgres, so nothing else
 * adds them. Database.buildModels creates missing tables. Existing columns are never changed.
 * Numbered 0000 so that the repairs which need these columns run after it.
 */
module.exports = {
  id: 'fork-pg-0000-missing-columns',
  phase: 'after',
  description: 'every model column exists',
  async run({ sequelize, adapter, logger }) {
    for (const model of Object.values(sequelize.models)) {
      const table = model.getTableName()
      for (const [attribute, definition] of Object.entries(model.rawAttributes)) {
        const column = definition.field || attribute
        if (await adapter.columnType(table, column)) continue
        try {
          await sequelize.getQueryInterface().addColumn(table, column, definition)
          logger.info(`[fork-pg-0000-missing-columns] Added column ${table}.${column}`)
        } catch (error) {
          // 23502: the column is NOT NULL without a default and the table has rows
          if (error.original?.code !== '23502') throw error
          logger.error(`[fork-pg-0000-missing-columns] Column ${table}.${column} is missing and was not added: it is NOT NULL without a default and ${table} has rows. Add it by hand.`)
        }
      }
    }
  }
}
