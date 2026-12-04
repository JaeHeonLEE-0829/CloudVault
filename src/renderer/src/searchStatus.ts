import type { IndexStatus } from '../../shared/types'
import { call } from './api'
import { useLive, type Live } from './useLive'

// Module level: useLive needs a stable loader.
const getSearchStatus = (): Promise<IndexStatus> => call('search:status')

/** The state of the name index, kept current by the main process. */
export function useSearchStatus(): Live<IndexStatus> {
  return useLive('search:update', getSearchStatus)
}
