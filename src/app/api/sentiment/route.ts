export function GET() {
  return Response.json({ success: false, error: 'News sentiment is not available. No news provider is connected.' }, { status: 501, headers: { 'Cache-Control': 'no-store' } })
}
