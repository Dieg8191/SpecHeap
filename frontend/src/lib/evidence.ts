/** Evidence files: early feedback in the browser. The server checks everything again. */

export const MAX_FILES = 5
export const MAX_FILE_BYTES = 5 * 1024 * 1024
/** For the file chooser. */
export const ACCEPTED = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.log'

const BINARY_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'])

export interface FileLike {
  name: string
  size: number
  type: string
}

export interface Upload {
  name: string
  content_base64: string
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** What is wrong with one file, or `null` when it can be sent. */
export function fileProblem(file: FileLike): string | null {
  if (file.size === 0) return 'The file is empty.'
  if (file.size > MAX_FILE_BYTES) return `Larger than ${formatSize(MAX_FILE_BYTES)}.`
  const isText = file.type === 'text/plain' || /\.(txt|log)$/i.test(file.name)
  if (!isText && !BINARY_TYPES.has(file.type)) return 'Only PNG, JPEG, GIF, WebP, PDF and text files are allowed.'
  return null
}

/** Every problem of a submission; empty when it can be sent. */
export function evidenceProblems(files: FileLike[]): string[] {
  const problems = files.flatMap((file) => {
    const problem = fileProblem(file)
    return problem ? [`${file.name}: ${problem}`] : []
  })
  if (files.length > MAX_FILES) problems.unshift(`Attach at most ${MAX_FILES} files (now ${files.length}).`)
  return problems
}

/** A name for an image pasted from the clipboard. */
export function pastedName(position: number, type: string): string {
  const extension = type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
  return `pasted-${position}.${extension}`
}

export async function toUpload(file: Pick<File, 'name' | 'arrayBuffer'>): Promise<Upload> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  // In slices: a single call with millions of arguments overflows the stack.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }
  return { name: file.name, content_base64: btoa(binary) }
}
