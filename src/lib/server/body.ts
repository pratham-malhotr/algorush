/** Reads a JSON body without buffering more than the limit. Oversized or invalid bodies return null. */
export async function readJson(request: Request, maxBytes = 256 * 1024): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (Number(request.headers.get('content-length')) > maxBytes || !request.body) return null
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      if (size > maxBytes) return null
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return null
  }
}
