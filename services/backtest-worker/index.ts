import { UnrecoverableError, Worker } from 'bullmq'

// Backtests run in the app. This queue fails its jobs instead of returning invented metrics.
const worker = new Worker('backtest-queue', async () => {
  throw new UnrecoverableError('Queued backtests are not implemented.')
}, { connection: { url: process.env.REDIS_URL || 'redis://localhost:6379' } })

worker.on('failed', (job, error) => console.error(`[Backtest Worker] Job ${job?.id} rejected. ${error.message}`))
