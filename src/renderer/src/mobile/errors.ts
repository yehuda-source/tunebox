import { friendlyError } from '@shared/errors'

export const errorMessage = (err: unknown): string =>
  err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err)

/** Recovery steps that are available on phones. */
export function phoneDownloadError(message: string): string {
  if (/Sign in to confirm your age|age.restricted|inappropriate for some users/i.test(message))
    return 'This upload is age-restricted. Try another upload of the same song.'
  if (
    /not a bot|Sign in to confirm|Please sign in|only allows this upload when signed in|members-only|Join this channel/i.test(
      message
    )
  )
    return 'YouTube requires sign-in for this upload. Try another upload of the same song.'
  if (/EACCES|EPERM|Permission denied|can.t write to the download folder/i.test(message))
    return 'TuneBox can’t write to its Music folder. Check available storage and try again.'
  return friendlyError(message)
}
