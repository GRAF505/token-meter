import { expect, test } from 'claude-code/testing'

const USAGE = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 }
const BAND = {
  plugin: 'token-meter',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 100, scroll: { offset: 0, bodyRows: 6 }, view: {} },
} as const
const PANE = {
  plugin: 'token-meter',
  component: 'Pane',
  requestId: 'token-meter',
  props: { title: 'Tokens per task', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

// stands in for the engine: usage, redact and a model response with fixed usage
function engine(on: any, pct?: number) {
  on('session.usage', () => ({
    value: { rateLimits: pct === undefined ? [] : [{ kind: 'five_hour', percentUsed: pct }], cost: { usd: 1 }, context: {} },
  }))
  on('session.redact', (_: unknown, e: { text: string }) => ({ value: e.text.replace(/sk-\w+/g, '[redacted]') }))
  on('command.register', () => ({ value: { command: 'tokens' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number }) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE }
  })
  on('turn.complete', () => ({ text: '' }))
  on('session.measure', (_: unknown, e: { changed: string[] }) => ({ changed: e.changed }))
}

async function step($: any, turnId: string, agentId?: string) {
  const st = $.turn.step({ turnId, index: 0, model: 'm', messageCount: 1, ...(agentId ? { agentId } : {}) })
  for await (const _ of st) void _
  return st.result
}
const measure = ($: any, pct: number) =>
  $.session.measure({ context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: pct }], cost: { usd: 2 }, changed: ['rateLimits'] })

test('main-loop and subagent steps add up in one task, on every surface', async ($, on) => {
  engine(on)
  await $.turn.start({ text: 'fix the bug', turnId: 't1' })
  await step($, 't1')
  await $.turn.start({ text: 'sub', turnId: 'a-t1', agentId: 'a1' })
  await step($, 'a-t1', 'a1')
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as any)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Last task: 30 tok/ }))?.text).toContain('30 tok.')
    await ui.unmount()
  }
})

test('a step after a reload still lands in a task', async ($, on) => {
  engine(on)
  await step($, 'lost')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /after reload/ }))?.text).toContain('15')
  await ui.unmount()
})

test('a 5h window reset keeps what the task already used', async ($, on) => {
  engine(on, 10)
  await $.turn.start({ text: 'long job', turnId: 't1' })
  for (const p of [30, 5, 8]) await measure($, p)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /long job/ }))?.text).toContain('≈28 %')
  await ui.unmount()
})

test('titles are masked, or hidden when showTitles is off', async ($, on) => {
  engine(on)
  await $.turn.start({ text: 'key sk-abc123 here', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /key/ }))?.text).toContain('[redacted]')
  await ui.unmount()
})

test('showTitles off numbers the tasks', { options: { showTitles: false } }, async ($, on) => {
  engine(on)
  await $.turn.start({ text: 'secret plan', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /secret plan/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Task 1/ })).toBeDefined()
  await ui.unmount()
})

test('Russian strings when lang is ru', { options: { lang: 'ru' } }, async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Задач пока нет/ }))?.text).toBe('Задач пока нет')
  await ui.unmount()
})

test('a value an older version stored is declined', async ($, on) => {
  on('state.get', () => ({ value: { value: [{ id: 'x', title: 'old' }], version: 1 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /No tasks yet/ }))?.text).toBe('No tasks yet')
  await ui.unmount()
})

test('the hide button hides the band', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'hide' })
  expect(await ui.find({ type: 'Text', text: /No tasks yet/ })).toBeUndefined()
  await ui.unmount()
})

test('a small task gets a near-empty bar, not a full one', async ($, on) => {
  engine(on)
  await $.turn.start({ text: 'tiny', turnId: 't1' })
  await step($, 't1')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Last task/ }))?.text).toMatch(/^░+ Last task/)
  await ui.unmount()
})

test('showLimit off drops the limit row, an empty band is one line', { options: { showLimit: false } }, async ($, on) => {
  engine(on, 40)
  await measure($, 40)
  const term = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await term.find({ type: 'Text', text: /5h limit/ })).toBeUndefined()
  expect((await term.find({ type: 'Text', text: /No tasks yet/ }))?.text).toBe('No tasks yet')
  await term.unmount()
  await $.turn.start({ text: 'job', turnId: 't1' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /5h limit/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Last task/ })).toBeDefined()
  await ui.unmount()
})
