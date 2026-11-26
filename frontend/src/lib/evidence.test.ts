import { describe, expect, it } from 'vitest'
import { MAX_FILE_BYTES, evidenceProblems, fileProblem, formatSize, pastedName, toUpload } from './evidence'

const file = (name: string, size = 10, type = '') => ({ name, size, type })

describe('fileProblem', () => {
  it('accepts images, PDF and text', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain']) {
      expect(fileProblem(file('a', 10, type))).toBeNull()
    }
    expect(fileProblem(file('server.log'))).toBeNull()
  })

  it('rejects empty, oversize and other files', () => {
    expect(fileProblem(file('a.txt', 0))).toMatch(/empty/)
    expect(fileProblem(file('a.txt', MAX_FILE_BYTES))).toBeNull()
    expect(fileProblem(file('a.txt', MAX_FILE_BYTES + 1))).toMatch(/5\.0 MB/)
    expect(fileProblem(file('a.exe', 10, 'application/x-msdownload'))).toMatch(/Only/)
    expect(fileProblem(file('a.svg', 10, 'image/svg+xml'))).toMatch(/Only/)
  })
})

describe('evidenceProblems', () => {
  it('limits the number of files and names the bad ones', () => {
    const five = Array.from({ length: 5 }, (_, index) => file(`${index}.txt`))
    expect(evidenceProblems(five)).toEqual([])
    expect(evidenceProblems([...five, file('six.txt')])[0]).toMatch(/at most 5/)
    expect(evidenceProblems([file('empty.txt', 0)])).toEqual(['empty.txt: The file is empty.'])
  })
})

describe('formatting and upload', () => {
  it('formats sizes', () => {
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(2048)).toBe('2 KB')
    expect(formatSize(3 * 1024 * 1024)).toBe('3.0 MB')
  })

  it('names pasted images', () => {
    expect(pastedName(1, 'image/png')).toBe('pasted-1.png')
    expect(pastedName(2, 'image/jpeg')).toBe('pasted-2.jpg')
  })

  it('round-trips bytes through base64, including large files', async () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index % 256)
    const upload = await toUpload({ name: 'b.bin', arrayBuffer: async () => bytes.buffer })
    expect(upload.name).toBe('b.bin')
    expect(Uint8Array.from(atob(upload.content_base64), (c) => c.charCodeAt(0))).toEqual(bytes)
  })
})
