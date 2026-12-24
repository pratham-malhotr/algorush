import { UnrecoverableError, Worker } from 'bullmq'

// Live execution does not exist yet. Every job fails, so no caller can mistake a stub for a filled order.
const worker = new Worker('execution-queue', async () => {
  throw new UnrecoverableError('Live order execution is disabled.')
}, { connection: { url: process.env.REDIS_URL || 'redis://localhost:6379' } })

worker.on('failed', (job, error) => console.error(`[Execution Engine] Job ${job?.id} rejected. ${error.message}`))
