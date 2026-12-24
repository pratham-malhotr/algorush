export function POST() {
  return Response.json({ success: false, error: 'Bitcoin payments are not available yet. Do not send funds.' }, { status: 501, headers: { 'Cache-Control': 'no-store' } })
}
