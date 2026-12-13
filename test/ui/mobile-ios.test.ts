// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryTrack, TrackRef } from '@shared/types'
import { Files, Ytdlp } from '@renderer/mobile/native'

vi.mock('@renderer/mobile/native', () => ({
  isIos: true,
  Files: {
    dirs: vi.fn(),
    readText: vi.fn(),
    writeText: vi.fn(),
    existing: vi.fn(),
    remove: vi.fn(),
    mkdirs: vi.fn(),
    stat: vi.fn(),
    squareCover: vi.fn(),
    move: vi.fn()
  },
  Ytdlp: {
    start: vi.fn(),
    update: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn(),
    tag: vi.fn(),
    addListener: vi.fn()
  },
  NativePlayer: { addListener: vi.fn() }
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn() } }))

const music = '/test/Documents/Music'
const saved: LibraryTrack = {
  id: 1,
  path: music + '/Artist/Album/Track.m4a',
  title: 'Track',
  artist: 'Artist',
  album: 'Album',
  albumArtist: 'Artist',
  trackNumber: 1,
  year: null,
  durationSec: 180,
  videoId: 'saved-video',
  hasCover: false,
  addedAt: 1
}
const online: TrackRef = { title: 'New song', artists: ['Artist'], videoId: 'online-video' }

async function launch(): Promise<typeof window.api> {
  const { installMobileApi } = await import('@renderer/mobile/api')
  await installMobileApi()
  return window.api
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  localStorage.setItem('tunebox.ytdlpChecked', String(Date.now()))
  vi.mocked(Files.dirs).mockResolvedValue({
    files: '/test/data',
    external: '/test/data',
    cache: '/test/cache',
    music
  })
  vi.mocked(Files.readText).mockImplementation(async ({ path }) => ({
    text: path.endsWith('/info.txt')
      ? path.replace('info.txt', 'audio.m4a') + '\t20261213\t180'
      : JSON.stringify({
          tracks: [saved],
          playlists: [{ id: 1, name: 'My / Mix', trackIds: [1], createdAt: 1 }]
        })
  }))
  vi.mocked(Files.existing).mockImplementation(async ({ paths }) => ({ paths }))
  vi.mocked(Files.remove).mockResolvedValue()
  vi.mocked(Files.mkdirs).mockResolvedValue()
  vi.mocked(Files.squareCover).mockResolvedValue({ size: 1 })
  vi.mocked(Files.writeText).mockResolvedValue()
  vi.mocked(Ytdlp.cancel).mockResolvedValue({ canceled: false })
  vi.mocked(Files.stat).mockImplementation(async ({ path }) => ({
    exists: path.endsWith('/audio.m4a'),
    size: 1,
    dir: false
  }))
  vi.mocked(Ytdlp.start).mockResolvedValue({
    version: '1',
    musicDir: music,
    cacheDir: '/test/cache'
  })
  vi.mocked(Ytdlp.run).mockResolvedValue({ exitCode: 0, out: 'ok', err: '' })
})

describe('iOS backend', () => {
  it('opens the library and exports a playlist even when the downloader cannot initialize', async () => {
    vi.mocked(Ytdlp.start).mockRejectedValue(new Error('Python failed'))
    const api = await launch()
    expect(await api.library.tracks()).toEqual([saved])
    expect(await api.downloads.list()).toEqual([])
    expect((await api.tools.status()).startupError).toBe('Python failed')
    expect(await api.playlists.exportM3u(1)).toContain('Playlists/My _ Mix [1].m3u8')
    expect(Files.writeText).toHaveBeenCalledWith({
      path: '/test/Documents/Playlists/My _ Mix [1].m3u8',
      text: '#EXTM3U\n#EXTINF:180,Artist - Track\n../Music/Artist/Album/Track.m4a\n'
    })
  })

  it('updates sign-in instructions on previously failed downloads', async () => {
    vi.mocked(Files.readText).mockResolvedValue({
      text: JSON.stringify({
        jobs: [
          {
            id: 'old',
            track: online,
            status: 'error',
            error:
              'YouTube only allows this upload when signed in. Turn on Settings → YouTube sign-in, then retry.'
          }
        ]
      })
    })
    const api = await launch()
    expect((await api.downloads.list())[0].error).toBe(
      'YouTube requires sign-in for this upload. Try another upload of the same song.'
    )
  })

  it('does not save a canceled download after tagging finishes', async () => {
    let finishTag: (() => void) | undefined
    vi.mocked(Ytdlp.tag).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishTag = resolve
        })
    )
    const api = await launch()
    await api.downloads.enqueue([online])
    await vi.waitFor(() => expect(finishTag).toBeTypeOf('function'))
    const [job] = await api.downloads.list()
    await api.downloads.cancel(job.id)
    expect((await api.downloads.list())[0].status).toBe('canceled')
    await api.downloads.clearFinished()
    finishTag?.()
    const workPath = '/test/cache/downloads/' + job.id
    await vi.waitFor(() =>
      expect(
        vi.mocked(Files.remove).mock.calls.filter(([arg]) => arg.path === workPath)
      ).toHaveLength(2)
    )
    expect(await api.library.tracks()).toEqual([saved])
    expect(await api.downloads.list()).toEqual([])
    expect(Files.move).not.toHaveBeenCalled()
  })

  it('selects only compatible downloads and reports a missing M4A without retrying', async () => {
    vi.mocked(Ytdlp.run).mockResolvedValue({
      exitCode: 1,
      out: '',
      err: 'ERROR: Requested format is not available'
    })
    const api = await launch()
    await api.downloads.enqueue([online])
    await vi.waitFor(async () =>
      expect((await api.downloads.list())[0]).toMatchObject({
        status: 'error',
        error: 'This upload has no compatible M4A audio. Try another upload of the same song.'
      })
    )
    expect(Ytdlp.run).toHaveBeenCalledTimes(1)
    expect(vi.mocked(Ytdlp.run).mock.calls[0][0].args.slice(0, 2)).toEqual([
      '-f',
      'bestaudio[ext=m4a]'
    ])
    expect(Ytdlp.tag).not.toHaveBeenCalled()
  })

  it('runs a YouTube diagnostic and reports an update failure separately', async () => {
    const api = await launch()
    await api.library.tracks()
    vi.mocked(Ytdlp.update).mockRejectedValue(new Error('Update failed'))
    await expect(api.tools.update()).rejects.toThrow('Update failed')
    expect((await api.tools.status()).busy).toBeNull()
    expect((await api.tools.status()).selfTest).toBeNull()
    expect((await api.tools.selfTest()).selfTest?.ok).toBe(true)
    expect(Ytdlp.run).toHaveBeenCalledWith(
      expect.objectContaining({ args: expect.arrayContaining(['--simulate']) })
    )
    vi.mocked(Ytdlp.run).mockResolvedValue({
      exitCode: 1,
      out: '',
      err: 'ERROR: Sign in to confirm you’re not a bot'
    })
    const result = await api.tools.selfTest()
    expect(result.selfTest).toMatchObject({
      ok: false,
      message: 'YouTube requires sign-in for this upload. Try another upload of the same song.'
    })
  })
})
