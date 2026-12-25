const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const { bootPostgres, seedLibrary } = require('./pgFixtures')

// Creating, opening or editing a collection loads its books in the order the user gave them.
// The Postgres block runs only when ABS_TEST_POSTGRES_URL points at a disposable database.
function collectionOrderTests(getDatabase, getSeed) {
  it('returns the books of a collection in collection order', async () => {
    const Database = getDatabase()
    const { bookIds, libraryId } = getSeed()
    const reversed = [...bookIds].reverse()
    const collection = await Database.collectionModel.create({ name: 'Reversed', libraryId })
    // Insert out of order, so insertion order cannot pass for collection order
    for (const bookId of bookIds) {
      await Database.collectionBookModel.create({ collectionId: collection.id, bookId, order: reversed.indexOf(bookId) + 1 })
    }

    const books = await collection.getBooksExpandedWithLibraryItem()
    expect(books.map((b) => b.id)).to.deep.equal(reversed)

    const json = await collection.getOldJsonExpanded(null)
    expect(json.books.map((b) => b.media.id)).to.deep.equal(reversed)
  })
}

describe('Collection book order', () => {
  describe('sqlite', () => {
    let Database
    let seed
    before(async () => {
      Database = require('../../../server/Database')
      global.ServerSettings = { sortingIgnorePrefix: false }
      Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
      Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
      await Database.buildModels()
      seed = await seedLibrary(Database)
    })
    after(async () => {
      await Database.sequelize.close()
      Database.sequelize = null
    })
    collectionOrderTests(
      () => Database,
      () => seed
    )
  })

  describe('postgres', function () {
    this.timeout(60000)
    let Database
    let restore
    let seed
    before(async function () {
      if (!process.env.ABS_TEST_POSTGRES_URL) return this.skip()
      Database = require('../../../server/Database')
      restore = await bootPostgres(Database, true)
      seed = await seedLibrary(Database)
    })
    after(async () => {
      if (restore) await restore()
    })
    collectionOrderTests(
      () => Database,
      () => seed
    )
  })
})
