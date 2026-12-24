import { databaseConfigured } from './db'
import { advanceEverything } from './testnetRuns'

const every = 10_000
const afterFailure = 60_000
// Kept on globalThis so that reloading code in development does not start a second loop.
const worker = globalThis as typeof globalThis & { algorushPaperWorker?: { enabled: boolean; running: boolean; again: boolean } }
const state = worker.algorushPaperWorker ??= { enabled: false, running: false, again: false }

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref() })

async function run() {
  for (;;) {
    state.again = false
    const work = await advanceEverything().catch(error => {
      console.error('Paper trading worker failed.', error instanceof Error ? error.message : error)
      return undefined
    })
    if (work && !work.accounts && !work.runs && !state.again) break // Nothing is running, so the database can sleep.
    await pause(work === undefined ? afterFailure : every)
  }
  state.running = false
}

/** Starts the loop if it has stopped. Call after anything that may leave a strategy running. */
export function wakePaperWorker() {
  state.again = true
  if (!state.enabled || state.running) return
  state.running = true
  void run()
}

/** Keeps strategies running on a server that stays up. Vercel stops idle servers, so there /api/paper/tick does this. */
export function startPaperWorker() {
  if (process.env.VERCEL || !databaseConfigured()) return
  state.enabled = true
  wakePaperWorker()
}
