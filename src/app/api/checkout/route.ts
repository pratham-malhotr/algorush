export function POST() {
  return Response.json({ success: false, error: 'Card payments are not available yet.' }, { status: 501, headers: { 'Cache-Control': 'no-store' } })
}
