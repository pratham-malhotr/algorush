export function isSameOriginRequest(request: Request) {
  const source = request.headers.get('origin')
  if (!source || (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) return false
  try {
    const origin = new URL(source)
    const host = request.headers.get('host') ?? new URL(request.url).host
    return origin.host.toLowerCase() === host.toLowerCase() &&
      (origin.protocol === 'https:' || (process.env.NODE_ENV !== 'production' && origin.protocol === 'http:'))
  } catch {
    return false
  }
}

export { isSameOriginRequest as isSameOriginExchangeRequest }
