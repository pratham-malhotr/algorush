import assert from 'node:assert/strict'
import test from 'node:test'

const stored = new Map<string, string>()
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value) },
  removeItem: (key: string) => { stored.delete(key) },
}
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage } })

test('AI keys and builder work do not pass from one user to the next', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ accounts: [] }))
  stored.set('algorush_claude_api_key', 'guest-key') // Present when the page loads.
  const { claimBrowserData } = await import('../src/lib/account/browserData')
  const { useBuilderStore: builder } = await import('../src/store/useBuilderStore')
  const { useExchangeStore: exchanges } = await import('../src/store/useExchangeStore')

  claimBrowserData(null)
  claimBrowserData('alice') // The guest signs in and keeps their own key.
  assert.equal(builder.getState().claudeApiKey, 'guest-key')
  builder.getState().setGroqApiKey('alice-key')
  builder.getState().addChatMessage({ role: 'user', content: 'private idea' })
  exchanges.setState({ accounts: [{ id: 'a' } as never] })
  claimBrowserData('alice')
  assert.equal(exchanges.getState().accounts.length, 1)

  claimBrowserData(null)
  assert.deepEqual([...stored.values()].filter(value => /key/.test(value)), [])
  assert.deepEqual([builder.getState().claudeApiKey, builder.getState().groqApiKey], ['', ''])
  assert.doesNotMatch(JSON.stringify(builder.getState().chatHistory), /private idea/)
  assert.equal(exchanges.getState().accounts.length, 0)

  // Another tab already switched to Bob. This tab forgets Alice but keeps the key Bob stored.
  claimBrowserData('alice')
  builder.getState().setGroqApiKey('alice-key')
  stored.set('algorush_browser_owner', 'bob')
  stored.set('algorush_groq_api_key', 'bob-key')
  claimBrowserData('bob')
  assert.equal(builder.getState().groqApiKey, 'bob-key')
})
