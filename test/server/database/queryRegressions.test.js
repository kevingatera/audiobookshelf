const { expect } = require('chai')
const { randomUUID } = require('crypto')
const { Sequelize } = require('sequelize')
const { bootPostgres, seedLibrary } = require('./pgFixtures')

// Each case runs on SQLite and, when ABS_TEST_POSTGRES_URL points at a disposable database, on Postgres.
function queryTests(getDatabase) {
  const bookFilters = require('../../../server/utils/queries/libraryItemsBookFilters')
  let Database
  let seed
  let user

  beforeEach(async () => {
    global.MetadataPath = global.MetadataPath || require('os').tmpdir()
    Database = getDatabase()
    seed = await seedLibrary(Database)
    user = await Database.userModel.create({ id: randomUUID(), username: randomUUID(), type: 'admin', isActive: true, permissions: { accessAllTags: true, accessAllLibraries: true, accessExplicitContent: true }, extraData: {}, bookmarks: [] })
    user.mediaProgresses = []
  })

  const books = async (filterGroup, filterValue, sortBy, sortDesc, collapse) => bookFilters.getFilteredLibraryItems(seed.libraryId, user, filterGroup, filterValue, sortBy, sortDesc, collapse, [], 20, 0)

  it('counts the books of a collapsed series', async () => {
    const { libraryItems } = await books(null, null, 'media.metadata.title', false, true)
    expect(libraryItems[0].collapsedSeries.numBooks).to.equal(3)
  })

  it('finds books and podcasts by their identifiers in any case', async () => {
    await Database.bookModel.update({ asin: 'B08ABC1234', isbn: '080442957X' }, { where: { id: seed.bookIds[0] } })
    await Database.podcastModel.update({ itunesId: 'ID77', itunesArtistId: 'AR88' }, { where: { id: seed.podId } })
    const library = { id: seed.libraryId, mediaType: 'book', settings: {} }
    for (const query of ['b08abc1234', '080442957x']) expect((await bookFilters.search(user, library, query, 5, 0)).book).to.have.length(1)
    const podcastFilters = require('../../../server/utils/queries/libraryItemsPodcastFilters')
    for (const query of ['id77', 'ar88']) expect((await podcastFilters.search(user, library, query, 5, 0)).podcast).to.have.length(1)
  })

  it('counts the books of an author found by search', async () => {
    const authorFilters = require('../../../server/utils/queries/authorFilters')
    const [author] = await authorFilters.search(seed.libraryId, { matchExpression: () => "name = 'Jane Doe'" }, 5, 0)
    expect(author.numBooks).to.equal(3)
  })

  it('totals the duration of series sorted by duration', async () => {
    const library = { id: seed.libraryId, mediaType: 'book', settings: {} }
    const { series } = await require('../../../server/utils/queries/seriesFilters').getFilteredSeries(library, user, 'all', 'totalDuration', true, [], 10, 0)
    expect(series[0].totalDuration).to.equal(183)
  })

  for (const [filter, count] of [['supplementary', 1], ['no-supplementary', 1]]) {
    it(`filters collapsed series by ${filter} ebooks`, async () => {
      // The first book gets the supplementary file, so the other two form the collapsed series without it
      const item = await Database.libraryItemModel.findOne({ where: { mediaId: seed.bookIds[0] } })
      await item.update({ libraryFiles: [{ ino: '9', isSupplementary: true, metadata: { ext: '.pdf' } }] })
      expect((await books('ebooks', filter, 'media.metadata.title', false, true)).count).to.equal(count)
    })
  }

  it('sorts and filters a timestamp written as the published year', async () => {
    await Database.bookModel.update({ publishedYear: '20191105120000' }, { where: { id: seed.bookIds[0] } })
    const sorted = await books(null, null, 'media.metadata.publishedYear', true, false)
    expect(sorted.libraryItems[0].media.publishedYear).to.equal('20191105120000')
    expect((await books('publishedDecades', '2000', 'media.metadata.title', false, false)).count).to.equal(2)
  })

  it('sorts and filters a full date by its year', async () => {
    await Database.bookModel.update({ publishedYear: '2001-06-15' }, { where: { id: seed.bookIds[1] } })
    const sorted = await books(null, null, 'media.metadata.publishedYear', true, false)
    expect(sorted.libraryItems.map((item) => item.media.publishedYear)).to.deep.equal(['2002', '2001-06-15', '2000'])
    expect((await books('publishedDecades', '2000', 'media.metadata.title', false, false)).count).to.equal(3)
  })

  it('puts a missing published year first ascending and last descending', async () => {
    await Database.bookModel.update({ publishedYear: null }, { where: { id: seed.bookIds[1] } })
    const years = async (desc) => (await books(null, null, 'media.metadata.publishedYear', desc, false)).libraryItems.map((item) => item.media.publishedYear)
    expect(await years(false)).to.deep.equal([null, '2000', '2002'])
    expect(await years(true)).to.deep.equal(['2002', '2000', null])
  })

  it('lists recent episodes without a publish date last', async () => {
    await Database.podcastEpisodeModel.update({ publishedAt: null, audioFile: { ino: 'n', duration: 1, metadata: {} } }, { where: { podcastId: seed.podId, title: 'Ep 0' } })
    await Database.podcastEpisodeModel.update({ audioFile: { ino: 'd', duration: 1, metadata: {} } }, { where: { podcastId: seed.podId, title: 'Ep 1' } })
    const library = { id: seed.libraryId, mediaType: 'podcast', settings: {} }
    const episodes = await require('../../../server/utils/queries/libraryItemsPodcastFilters').getRecentEpisodes(user, library, 10, 0)
    expect(episodes.map((episode) => episode.title)).to.deep.equal(['Ep 1', 'Ep 0'])
  })

  it('lists and edits playlists holding a podcast episode', async () => {
    const episode = await Database.podcastEpisodeModel.findOne({ where: { podcastId: seed.podId } })
    await Database.podcastEpisodeModel.update({ audioFile: { ino: 'e', duration: 9, metadata: {} } }, { where: { id: episode.id } })
    const playlist = await Database.playlistModel.create({ name: 'P', libraryId: seed.libraryId, userId: user.id })
    await Database.playlistMediaItemModel.create({ playlistId: playlist.id, mediaItemId: episode.id, mediaItemType: 'podcastEpisode', order: 1 })

    const [listed] = await Database.playlistModel.getOldPlaylistsForUserAndLibrary(user.id, seed.libraryId)
    expect(listed.items[0].libraryItem.path).to.equal('/tmp/books/pod')
    const [found] = await Database.playlistModel.getPlaylistsForMediaItemIds([episode.id])
    expect(found.playlistMediaItems[0].mediaItem.podcast.libraryItem.libraryFiles).to.deep.equal([])
  })

  for (const [controller, id] of [['LibraryItemController', 'foo'], ['SeriesController', 'abc']]) {
    it(`answers 404 for the id "${id}" in ${controller}`, async () => {
      let code
      const res = { sendStatus: (status) => (code = status) }
      await require(`../../../server/controllers/${controller}`).middleware({ params: { id }, user, query: {} }, res, () => {})
      expect(code).to.equal(404)
    })
  }

  it('reports an old li_ id in a local session sync as not found', async () => {
    const PlaybackSessionManager = require('../../../server/managers/PlaybackSessionManager')
    const result = await new PlaybackSessionManager().syncLocalSession(user, { id: 'play_local_1', libraryItemId: 'li_abc123' }, {})
    expect(result).to.include({ success: false, error: 'Media item not found' })
  })

  it('matches no series for an author filter that is not an id', async () => {
    const library = { id: seed.libraryId, mediaType: 'book', settings: {} }
    const filter = `authors.${Buffer.from('foo').toString('base64')}`
    const { count } = await require('../../../server/utils/queries/seriesFilters').getFilteredSeries(library, user, filter, 'name', false, [], 10, 0)
    expect(count).to.equal(0)
  })

  it('excludes nothing when a hidden series id is not an id', async () => {
    const found = await Database.seriesModel.count({ where: { libraryId: seed.libraryId, id: { [Sequelize.Op.notIn]: ['foo'] } } })
    expect(found).to.equal(1)
  })
}

describe('Query regressions', () => {
  describe('sqlite', () => {
    let Database
    before(async () => {
      Database = require('../../../server/Database')
      global.ServerSettings = { sortingIgnorePrefix: false }
      Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
      Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
      await Database.buildModels()
    })
    after(async () => {
      await Database.sequelize.close()
      Database.sequelize = null
    })
    queryTests(() => Database)
  })

  describe('postgres', function () {
    this.timeout(60000)
    let Database
    let restore
    before(async function () {
      if (!process.env.ABS_TEST_POSTGRES_URL) return this.skip()
      Database = require('../../../server/Database')
      restore = await bootPostgres(Database, true)
    })
    after(async () => {
      if (restore) await restore()
    })
    queryTests(() => Database)
  })
})
