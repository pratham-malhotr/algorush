export function GET() {
  return Response.json({ success: false, error: 'The strategies API is not available yet.' }, { status: 501, headers: { 'Cache-Control': 'no-store' } })
}
