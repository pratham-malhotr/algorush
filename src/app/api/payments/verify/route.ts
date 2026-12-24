export function POST() {
  return Response.json({ success: false, error: 'Payment verification is not available yet. No plan was changed.' }, { status: 501, headers: { 'Cache-Control': 'no-store' } })
}
