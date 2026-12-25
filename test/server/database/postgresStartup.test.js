const { expect } = require('chai')
const sinon = require('sinon')
const { bootPostgres, seedLibrary } = require('./pgFixtures')
const Logger = require('../../../server/Logger')

// Starts the app against databases in various states. Each test empties the schema, so use a disposable database.
describe('Postgres start-up', function () {
  this.timeout(120000)
  let Database
  let restore

  const query = (sql) => Database.sequelize.query(sql, { type: 'SELECT' })

  async function start(force) {
    restore = await bootPostgres(Database, force)
  }

  async function stop() {
    if (restore) await restore()
    restore = null
  }

  before(function () {
    if (!process.env.ABS_TEST_POSTGRES_URL) return this.skip()
    Database = require('../../../server/Database')
  })

  beforeEach(async () => {
    await start(true)
    await Database.sequelize.query('DROP SCHEMA public CASCADE')
    await Database.sequelize.query('CREATE SCHEMA public')
    await stop()
  })

  afterEach(async () => {
    sinon.restore()
    await stop()
  })

  const leftovers = {
    'an unrelated table': 'CREATE TABLE unrelated (id integer); INSERT INTO unrelated VALUES (1)',
    'a first start stopped after the migrations table': "CREATE TABLE migrationsMeta (key varchar(255) NOT NULL, value varchar(255) NOT NULL); INSERT INTO migrationsMeta VALUES ('version', '2.0.0'), ('maxVersion', '2.0.0')"
  }
  for (const [name, sql] of Object.entries(leftovers)) {
    it(`creates the app tables in a database holding ${name}`, async () => {
      const { Sequelize } = require('sequelize')
      const sequelize = new Sequelize(process.env.ABS_TEST_POSTGRES_URL, { logging: false })
      await sequelize.query(sql)
      await sequelize.close()

      await start(false)

      expect(await query('SELECT count(*) AS n FROM libraryItems')).to.deep.equal([{ n: 0 }])
      if (name === 'an unrelated table') expect(await query('SELECT id FROM unrelated')).to.deep.equal([{ id: 1 }])
    })
  }

  // An existing database: it has a user, so start-up does not sync it
  async function startExisting(damage) {
    await start(false)
    await seedLibrary(Database)
    await Database.userModel.create({ username: 'root', type: 'root', isActive: true, permissions: {}, extraData: {}, bookmarks: [] })
    for (const sql of damage) await Database.sequelize.query(sql)
    await stop()
  }

  it('starts and keeps both rows when two series block the unique index', async () => {
    await startExisting(['DROP INDEX unique_series_name_per_library',
      'INSERT INTO series (id, name, nameIgnorePrefix, libraryId, createdAt, updatedAt) SELECT gen_random_uuid(), name, nameIgnorePrefix, libraryId, now(), now() FROM series',
      // Start-up removes series without books, so each needs one
      'UPDATE bookSeries SET seriesId = (SELECT s.id FROM series s WHERE s.id <> bookSeries.seriesId) WHERE sequence = \'1\''])
    const warn = sinon.spy(Logger, 'warn')

    await start(false)

    expect(await query('SELECT count(*) AS n FROM series')).to.deep.equal([{ n: 2 }])
    expect(warn.args.flat().join(' ')).to.contain('Skipping unique index unique_series_name_per_library')
  })

  it('adds the columns and tables an older database lacks', async () => {
    await startExisting(['ALTER TABLE sessions DROP COLUMN lastRefreshToken', 'ALTER TABLE libraryItems DROP COLUMN title', 'DROP TABLE apiKeys', "UPDATE migrationsMeta SET value = '2.19.0' WHERE key = 'version'"])

    await start(false)

    expect(await query('SELECT lastRefreshToken FROM sessions')).to.deep.equal([])
    expect(await query('SELECT id FROM apiKeys')).to.deep.equal([])
    expect(await query("SELECT title FROM libraryItems WHERE relPath = 'b0'")).to.deep.equal([{ title: 'Book 0' }])
  })

  it('logs a NOT NULL column it cannot add and starts', async () => {
    await startExisting(['INSERT INTO devices (id, createdAt, updatedAt) VALUES (gen_random_uuid(), now(), now())', 'ALTER TABLE devices DROP COLUMN createdAt'])
    const error = sinon.spy(Logger, 'error')

    await start(false)

    expect(error.args.flat().join(' ')).to.contain('devices.createdAt is missing and was not added')
    expect(await query('SELECT count(*) AS n FROM devices')).to.deep.equal([{ n: 1 }])
  })
})
