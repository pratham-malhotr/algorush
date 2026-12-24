import { createServer } from 'node:http'

// No risk rules are implemented here, so every order is refused.
const port = Number(process.env.RISK_PORT || 4001)
createServer((_request, response) => {
  response.writeHead(503, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify({ approved: false, reason: 'RISK_ENGINE_NOT_IMPLEMENTED' }))
}).listen(port, '127.0.0.1')
