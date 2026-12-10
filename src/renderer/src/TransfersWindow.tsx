import { useEffect } from 'react'
import type { ExtractJob, TransferState, VaultJob, XDriveState } from '../../shared/types'
import { call } from './api'
import { useLive } from './useLive'
import { useNoDropNavigation } from './ui'
import TransfersScreen from './screens/TransfersScreen'

// Stable loaders for useLive.
const getTransfers = (): Promise<TransferState> => call('transfer:get')
const getXDrive = (): Promise<XDriveState> => call('xdrive:get')
const getJobs = (): Promise<VaultJob[]> => call('vault:jobs')
const getExtractJobs = (): Promise<ExtractJob[]> => call('archive:jobs')

/** The second window (`index.html?window=transfers`): the transfers screen alone, without the side menu. */
export default function TransfersWindow() {
  const transfers = useLive('transfer:update', getTransfers)
  const xdrive = useLive('xdrive:update', getXDrive)
  const jobs = useLive('vault:jobs', getJobs)
  const extract = useLive('archive:jobs', getExtractJobs)

  useEffect(() => {
    document.title = 'CloudVault 전송'
  }, [])

  // Nothing here takes a dropped file: it must not make the window navigate to it.
  useNoDropNavigation()

  return (
    <div className="tw">
      <TransfersScreen live={transfers} xdrive={xdrive} jobs={jobs} extract={extract} active standalone />
    </div>
  )
}
