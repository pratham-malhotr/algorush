import type { TestnetRun } from './testnetRuns'

const runKey = 'algotext-testnet-run:'
// Kept apart from the run, so any tab can halt it without overwriting the tab that is trading.
const haltKey = 'algotext-testnet-halt:'

export const testnetTab = globalThis.crypto?.randomUUID?.() ?? String(Math.random())
export const testnetRunStarted = 'algotext-testnet-run-started'

function keys(prefix: string) {
  try {
    return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '').filter(key => key.startsWith(prefix))
  } catch {
    return [] // Storage is blocked, so no run can exist.
  }
}

export function readTestnetRun(id: string): TestnetRun | undefined {
  try {
    return JSON.parse(localStorage.getItem(runKey + id) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}

export const testnetRuns = () => keys(runKey).flatMap(key => readTestnetRun(key.slice(runKey.length)) ?? [])
export const openTestnetRuns = () => testnetRuns().filter(run => !run.endedAt)

/** Throws when the browser cannot store it, which must stop the order that depends on it. */
export function saveTestnetRun(run: TestnetRun) {
  localStorage.setItem(runKey + run.id, JSON.stringify(run))
}

export function startTestnetRun(run: Omit<TestnetRun, 'id' | 'startedAt' | 'tab'>) {
  for (const { id, endedAt } of testnetRuns()) {
    if (!endedAt) continue
    localStorage.removeItem(runKey + id)
    localStorage.removeItem(haltKey + id)
  }
  const started: TestnetRun = { ...run, id: crypto.randomUUID(), startedAt: Date.now(), tab: testnetTab }
  saveTestnetRun(started)
  window.dispatchEvent(new Event(testnetRunStarted))
  return started
}

export function testnetRunHalted(id: string) {
  try {
    return localStorage.getItem(haltKey + id) !== null
  } catch {
    return true
  }
}

/** Stops new testnet entries at once. Each run then sells what it still holds and ends. */
export function haltTestnetRuns() {
  for (const { id } of openTestnetRuns()) {
    try {
      localStorage.setItem(haltKey + id, String(Date.now()))
    } catch {
      // The run also halts when it sees that its paper strategy has stopped.
    }
  }
}
