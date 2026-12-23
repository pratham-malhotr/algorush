import { limited, limits } from '@/lib/server/rateLimit'
import { checkBearer } from '@/lib/server/secrets'

export async function GET(request: Request) {
  const denied = await limited(request, limits.compute) ?? checkBearer(request, 'METRICS_API_KEY')
  if (denied) return denied
  const metrics = [
    '# TYPE process_uptime_seconds gauge',
    `process_uptime_seconds ${process.uptime()}`,
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${process.memoryUsage().rss}`,
  ].join('\n') + '\n'
  return new Response(metrics, { headers: { 'Content-Type': 'text/plain; version=0.0.4', 'Cache-Control': 'no-store' } })
}
