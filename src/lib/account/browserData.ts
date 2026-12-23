import { useBuilderStore } from '@/store/useBuilderStore'
import { useExchangeStore } from '@/store/useExchangeStore'

const ownerKey = 'algorush_browser_owner'
const aiKeys = { claudeApiKey: 'algorush_claude_api_key', groqApiKey: 'algorush_groq_api_key', geminiApiKey: 'algorush_gemini_api_key' }
let shownTo: string | null | undefined // Undefined until the first answer from the server.

/**
 * Removes one person's AI keys and builder work once someone else, or nobody, is signed in.
 * A guest's own data stays when they sign in.
 */
export function claimBrowserData(userId: string | null) {
  let owner: string | null = null
  try {
    owner = localStorage.getItem(ownerKey)
    // Another tab may already have done this, in which case the stored keys belong to the new user.
    if (owner && owner !== userId) for (const key of Object.values(aiKeys)) localStorage.removeItem(key)
    if (userId) localStorage.setItem(ownerKey, userId)
    else localStorage.removeItem(ownerKey)
  } catch {
    // Storage is blocked, so only this page's memory holds anything.
  }
  const changed = (owner !== null && owner !== userId) || (!!shownTo && shownTo !== userId)
  const switched = shownTo !== undefined && shownTo !== userId
  shownTo = userId
  if (changed) {
    const read = (key: string) => { try { return localStorage.getItem(key) ?? '' } catch { return '' } }
    useBuilderStore.setState({
      ...useBuilderStore.getInitialState(),
      claudeApiKey: read(aiKeys.claudeApiKey), groqApiKey: read(aiKeys.groqApiKey), geminiApiKey: read(aiKeys.geminiApiKey),
    })
  }
  if (switched) useExchangeStore.getState().resetAccounts()
}
