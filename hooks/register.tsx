import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Limit, Task } from '../types'

const PANE = 'token-meter'
const tasks = atom({ plugin: 'token-meter', key: 'tasks' } as const, [], { shape: 'tasks-2' })
const limit = atom({ plugin: 'token-meter', key: 'limit' } as const, null)
const isHidden = atom({ plugin: 'token-meter', key: 'isHidden' } as const, false)

// ---------- строки ----------
const STR = {
  en: {
    k: 'k', m: 'M', dec: '.', limit: '5h limit', noData: 'no data yet', reset: 'resets', running: 'Task running',
    last: 'Last task', none: 'No tasks yet', tok: 'tok.', ofLimit: 'of limit', history: 'History', hide: 'Hide',
    paneTitle: 'Tokens per task', opened: 'The “Tokens per task” pane is open.', task: 'Task',
    legend: 'New tokens (cache reads excluded) · ≈ share of the 5h limit · $ estimate', total: 'Total',
    tasks: 'tasks', cache: 'cache', live: 'running', cont: '(continued)', reloaded: '(after reload)',
    greet: 'token-meter: bars above the prompt, /tokens for history', cmd: 'Tokens per task: open the history pane',
  },
  ru: {
    k: 'тыс.', m: 'млн', dec: ',', limit: 'Лимит 5 ч', noData: 'ещё нет данных', reset: 'сброс в', running: 'Задача идёт',
    last: 'Последняя задача', none: 'Задач пока нет', tok: 'ток.', ofLimit: 'лимита', history: 'История', hide: 'Скрыть',
    paneTitle: 'Токены по задачам', opened: 'Панель «Токены по задачам» открыта.', task: 'Задача',
    legend: 'Новые токены (без чтения кэша) · ≈ доля 5-часового лимита · оценка в $', total: 'Итого',
    tasks: 'задач', cache: 'кэш', live: 'идёт', cont: '(продолжение)', reloaded: '(после перезагрузки)',
    greet: 'token-meter: шкала над полем ввода, /tokens — история', cmd: 'Токены по задачам: открыть панель истории',
  },
}
type Str = (typeof STR)['en']

// ---------- числа ----------
const num = (x: number | undefined) => (typeof x === 'number' && Number.isFinite(x) ? x : 0)
function fmt(n: number, s: Str) {
  if (!Number.isFinite(n)) return '—'
  const k = Math.round(n / 1e3)
  if (k >= 1000) return `${(n / 1e6).toFixed(1).replace('.', s.dec)} ${s.m}`
  return n >= 1e3 ? `${k} ${s.k}` : `${Math.round(n)}`
}
const pct = (n: number, s: Str) => `${(Math.round(n * 10) / 10).toString().replace('.', s.dec)} %`
function clip(str: string, n: number) {
  const a = Array.from(str)
  return a.length > n ? a.slice(0, n - 1).join('') + '…' : str
}
function time(iso?: string) {
  if (!iso) return ''
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const limitLabel = (lim: Limit | null, s: Str) =>
  lim ? `${s.limit}: ${pct(lim.pct, s)}${lim.resetsAt ? ` · ${s.reset} ${time(lim.resetsAt)}` : ''}` : `${s.limit}: ${s.noData}`

type Mood = 'calm' | 'tense' | 'squint'
const COLOR: Record<Mood, string> = { calm: '#22c55e', tense: '#eab308', squint: '#ef4444' } // для SVG
const TEXT: Record<Mood, 'success' | 'warning' | 'error'> = { calm: 'success', tense: 'warning', squint: 'error' } // цвета темы
// шкала задачи от постоянной точки: полная = 8 % лимита, без данных о лимите — 100k токенов
const taskShare = (t: Task) => (t.limitDelta !== null ? t.limitDelta / 8 : t.fresh / 100_000)
const limitMood = (p: number): Mood => (p < 50 ? 'calm' : p < 80 ? 'tense' : 'squint')
const taskMood = (t: Task): Mood =>
  t.limitDelta !== null
    ? t.limitDelta < 3 ? 'calm' : t.limitDelta < 8 ? 'tense' : 'squint'
    : t.fresh < 30_000 ? 'calm' : t.fresh < 100_000 ? 'tense' : 'squint'

// ---------- пиксельные спрайты (Clawd — маскот Claude Code, шкала) ----------

// палитра спрайтов
const PAL: Record<string, string> = {
  B: '#d77757', // тело, фирменный оранжевый Claude Code
  K: '#1c100b', // глаза
  T: '#7cc8f0', // капля пота
}

// Clawd 16×10 клеток в поле 21×15 (запас под прыжок и каплю), как логотип при запуске Claude Code
const CLAWD = [
  '..BBBBBBBBBBBB..',
  '..BBBBBBBBBBBB..',
  '..BB.BBBBBB.BB..',
  '..BB.BBBBBB.BB..',
  'BBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBB',
  '..BBBBBBBBBBBB..',
  '..BBBBBBBBBBBB..',
]
const LEGS_A = [3, 10] // ноги шагают парами
const LEGS_B = [5, 12]
const DX = 2, DY = 3

// глаза по настроению: координаты внутри спрайта
const EYES: Record<Mood, [number, number][]> = {
  calm: [[4, 2], [4, 3], [11, 2], [11, 3]], // обычные глаза
  tense: [[4, 3], [11, 3]], // прищур: только нижняя половина
  squint: [[3, 2], [4, 3], [3, 4], [12, 2], [11, 3], [12, 4]], // > <
}

type Cells = Map<string, string>
const at = (x: number, y: number) => `${x + DX},${y + DY}`

function rects(cells: Iterable<[string, string]>, cell: number): string {
  let s = ''
  for (const [k, c] of cells) {
    const [x = 0, y = 0] = k.split(',').map(Number)
    s += `<rect x="${x * cell}" y="${y * cell}" width="${cell}" height="${cell}" fill="${PAL[c] ?? c}"/>`
  }
  return s
}

function bodyCells(): Cells {
  const m: Cells = new Map()
  CLAWD.forEach((row, y) => [...row].forEach((c, x) => c !== '.' && m.set(at(x, y), c)))
  return m
}

// ноги: поднятая пара на клетку короче
function legCells(raised: number[]): Cells {
  const m: Cells = new Map()
  for (const x of [...LEGS_A, ...LEGS_B]) {
    m.set(at(x, 8), 'B')
    if (!raised.includes(x)) m.set(at(x, 9), 'B')
  }
  return m
}

// глаза поверх тела; клетки глаз, не попавшие в форму, закрашиваются телом (прищур)
function eyeCells(mood: Mood): [string, string][] {
  const eyes = EYES[mood]
  const fill: [string, string][] = [[4, 2], [4, 3], [11, 2], [11, 3]]
    .filter(([x, y]) => !eyes.some(([a, b]) => a === x && b === y))
    .map(([x = 0, y = 0]) => [at(x, y), 'B'])
  return [...fill, ...eyes.map(([x, y]) => [at(x, y), 'K'] as [string, string])]
}

const svgOf = (inner: string, cell: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${21 * cell}" height="${15 * cell}" viewBox="0 0 ${21 * cell} ${15 * cell}" shape-rendering="crispEdges">${inner}</svg>`

// Clawd строки задачи: настроение по тяжести, в работе шагает и подпрыгивает, иногда моргает
function clawd(mood: Mood, isBusy: boolean, cell = 2): string {
  const face = rects(eyeCells(mood), cell)
  const frame = (raised: number[]) => rects(bodyCells(), cell) + rects(legCells(raised), cell) + face
  const blink =
    mood === 'squint'
      ? ''
      : `<g opacity="0">${rects([[4, 2], [4, 3], [11, 2], [11, 3]].map(([x = 0, y = 0]) => [at(x, y), 'B'] as [string, string]), cell)}${rects([[at(4, 3), 'K'], [at(11, 3), 'K']], cell)}<animate attributeName="opacity" values="0;1;0" keyTimes="0;0.94;0.98" calcMode="discrete" dur="${isBusy ? 2.4 : 6}s" repeatCount="indefinite"/></g>`
  const drop =
    mood === 'squint'
      ? `<g>${rects([[at(15, -2), 'T'], [at(15, -1), 'T']], cell)}<animateTransform attributeName="transform" type="translate" values="0 0;0 ${cell};0 ${cell * 2}" calcMode="discrete" dur="${isBusy ? 0.9 : 2.4}s" repeatCount="indefinite"/></g>`
      : ''
  if (!isBusy) return svgOf(frame([]) + blink + drop, cell)
  const step = (raised: number[], vals: string) =>
    `<g opacity="${vals[0]}">${frame(raised)}<animate attributeName="opacity" values="${vals}" calcMode="discrete" dur="0.5s" repeatCount="indefinite"/></g>`
  return svgOf(
    `<g>${step(LEGS_A, '1;0')}${step(LEGS_B, '0;1')}${blink}${drop}` +
      `<animateTransform attributeName="transform" type="translate" values="0 0;0 -${cell}" calcMode="discrete" dur="0.5s" repeatCount="indefinite"/></g>`,
    cell,
  )
}

// Clawd строки лимита: силуэт наполняется оранжевым снизу вверх по мере расхода лимита (share 0…1)
function clawdLimit(share: number, mood: Mood, cell = 2): string {
  const s = Math.max(0, Math.min(1, share))
  const all: [string, string][] = [...bodyCells(), ...legCells([])].map(([k]) => [k, 'B'])
  const order = [...all].sort((a, b) => Number(b[0].split(',')[1]) - Number(a[0].split(',')[1]))
  const filled = order.slice(0, Math.round(s * order.length))
  return svgOf(
    `<g fill-opacity="0.28">${rects(all.map(([k]) => [k, '#8f8a82'] as [string, string]), cell)}</g>${rects(filled, cell)}${rects(
      EYES[mood].map(([x, y]) => [at(x, y), 'K'] as [string, string]),
      cell,
    )}`,
    cell,
  )
}

// шкала: тёмная полупрозрачная дорожка + заливка цвета mood, нарезанная на пиксельные сегменты
function bar(share: number, mood: Mood, isBusy: boolean): string {
  const w = 200, h = 22, pad = 3, seg = 8 // сегмент 8 px: 6 заливки + 2 зазор
  const inner = w - pad * 2
  const s = Math.max(0, Math.min(1, share))
  // минимум один сегмент, если расход не нулевой: 0,3 % тоже должно быть видно
  const n = s > 0 ? Math.max(1, Math.round((s * inner) / seg)) : 0
  const c = COLOR[mood]
  let blocks = ''
  for (let i = 0; i < n; i++) {
    const x = pad + i * seg
    const bw = Math.min(seg - 2, w - pad - x)
    blocks += `<rect x="${x}" y="${pad}" width="${bw}" height="${h - pad * 2}" fill="${c}"/>`
  }
  // блик по верху сегментов
  const shine = n ? `<rect x="${pad}" y="${pad}" width="${Math.min(n * seg - 2, inner)}" height="3" fill="#fff" fill-opacity="0.28"/>` : ''
  const shade = n ? `<rect x="${pad}" y="${h - pad - 3}" width="${Math.min(n * seg - 2, inner)}" height="3" fill="#000" fill-opacity="0.18"/>` : ''
  // в работе: последний сегмент мигает, по заливке пробегает светлая полоса
  let busy = ''
  if (isBusy && n) {
    const lx = pad + (n - 1) * seg
    busy += `<rect x="${lx}" y="${pad}" width="${seg - 2}" height="${h - pad * 2}" fill="#fff"><animate attributeName="fill-opacity" values="0;0.45;0" dur="0.9s" repeatCount="indefinite"/></rect>`
    if (n > 2)
      busy += `<rect x="${pad}" y="${pad}" width="${seg - 2}" height="${h - pad * 2}" fill="#fff" fill-opacity="0.3"><animate attributeName="x" values="${Array.from({ length: n }, (_, i) => pad + i * seg).join(';')}" calcMode="discrete" dur="${Math.max(0.6, n * 0.06).toFixed(2)}s" repeatCount="indefinite"/></rect>`
  }
  // дорожка: чёрный с прозрачностью темнит и тёмный, и светлый фон; тонкий кант держит край на обеих темах
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges"><rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="5" fill="#000" fill-opacity="0.14" stroke="#808080" stroke-opacity="0.4" shape-rendering="geometricPrecision"/>${blocks}${shine}${shade}${busy}</svg>`
}

const textBar = (share: number, n = 16) => {
  const k = Math.round(Math.max(0, Math.min(1, share)) * n)
  return '█'.repeat(k) + '░'.repeat(n - k)
}

// ---------- учёт ----------
function newTask(id: string, title: string, usd: number, lim: Limit | null): Task {
  return {
    id, title, fresh: 0, cached: 0, usd: 0, startUsd: usd, startLimit: lim?.pct ?? null,
    lastLimit: lim?.pct ?? null, limitBase: 0, limitDelta: lim ? 0 : null, isDone: false,
  }
}

// доля лимита задачи; падение процента = окно сбросилось, набранное до сброса копится в limitBase
function applyMeasure(t: Task, usd: number | null, lim: Limit | null): Task {
  const next = usd === null ? t : { ...t, usd: Math.max(0, usd - t.startUsd) }
  if (!lim) return next
  // база лимита неизвестна (данных ещё не было) — долю не выдумываем, маскот судит по токенам
  if (t.startLimit === null) return { ...next, lastLimit: lim.pct }
  const start = t.startLimit ?? lim.pct
  const isReset = t.lastLimit !== null && lim.pct < t.lastLimit - 0.5
  const base = isReset ? t.limitBase + Math.max(0, (t.lastLimit ?? start) - start) : t.limitBase
  const from = isReset ? 0 : start
  return {
    ...next, startLimit: from, lastLimit: lim.pct, limitBase: base,
    limitDelta: Math.round((base + Math.max(0, lim.pct - from)) * 10) / 10,
  }
}

async function lastTaskId($: EngineInterface): Promise<string | null> {
  const list = await read($, tasks)
  return list.at(-1)?.id ?? null
}

export const register: Register = (on, options) => {
  const s: Str = STR[options?.lang === 'ru' ? 'ru' : 'en']
  const showTitles = options?.showTitles !== false
  const showLimit = options?.showLimit !== false
  const owner = new Map<string, string>() // agentId → задача, при которой агент запущен

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'tokens', description: s.cmd })
    if (options?.greet === true) $.ui.toast(s.greet)
    return next(e)
  })

  on('command.run', { command: 'tokens' }, async $ => {
    await update($, isHidden, () => false)
    await $.ui.open({ id: PANE, title: s.paneTitle })
    return { text: s.opened, isTextDisplayOnly: true }
  })
  // на случай, когда поверхность не передаёт команду мода: «/tokens» прямо в тексте
  on('prompt.submit', async ($, e, next) => {
    if (!/^\/tokens?\s*$/i.test(e.text.trim())) return next(e)
    await update($, isHidden, () => false)
    await $.ui.open({ id: PANE, title: s.paneTitle })
    return { drop: s.opened }
  })

  // задача = одно сообщение пользователя в главном цикле
  on('turn.start', async ($, e, next) => {
    if (e.agentId) {
      if (!owner.has(e.agentId)) {
        const id = await lastTaskId($)
        if (id) owner.set(e.agentId, id)
      }
      return next(e)
    }
    const u = await $.session.usage()
    const five = u.rateLimits.find(r => r.kind === 'five_hour')
    const lim: Limit | null = five ? { pct: five.percentUsed, resetsAt: five.resetsAt } : null
    const list = await read($, tasks)
    const raw = e.text.trim().replace(/\s+/g, ' ')
    const title = !raw ? s.cont : showTitles ? clip(await $.session.redact(raw), 60) : `${s.task} ${list.length + 1}`
    if (lim) await update($, limit, () => lim)
    await update($, tasks, l => [...l.map(t => ({ ...t, isDone: true })), newTask(e.turnId, title, num(u.cost?.usd), lim)].slice(-100))
    return next(e)
  })

  // каждый ответ модели (и агентов) — токены в свою задачу, одной записью
  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    const u = r?.usage
    if (!u) return r
    const id = e.agentId ? (owner.get(e.agentId) ?? (await lastTaskId($)) ?? e.turnId) : e.turnId
    if (e.agentId && !owner.has(e.agentId)) owner.set(e.agentId, id)
    // ход начался до перезагрузки мода — заводим задачу от текущей стоимости, чтобы не потерять токены
    if (!(await read($, tasks)).some(t => t.id === id)) {
      const su = await $.session.usage()
      const f5 = su.rateLimits.find(x => x.kind === 'five_hour')
      const seed = newTask(id, s.reloaded, num(su.cost?.usd), f5 ? { pct: f5.percentUsed, resetsAt: f5.resetsAt } : null)
      await update($, tasks, list => (list.some(t => t.id === id) ? list : [...list, seed].slice(-100)))
    }
    const fresh = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens)
    const cached = num(u.cache_read_input_tokens)
    await update($, tasks, list => list.map(t => (t.id === id ? { ...t, fresh: t.fresh + fresh, cached: t.cached + cached } : t)))
    return r
  })

  // лимит и $ движок присылает сам после хода и при сдвиге окна
  on('session.measure', async ($, e, next) => {
    const five = e.rateLimits.find(r => r.kind === 'five_hour')
    const lim: Limit | null = five ? { pct: five.percentUsed, resetsAt: five.resetsAt } : null
    const usd = e.cost ? num(e.cost.usd) : null
    if (lim) await update($, limit, () => lim)
    await update($, tasks, list => { const last = list.at(-1); return last ? [...list.slice(0, -1), applyMeasure(last, usd, lim)] : list })
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      const id = e.turnId
      await update($, tasks, list => list.map(t => (t.id === id ? { ...t, isDone: true } : t)))
    }
    return next(e)
  })

  // ---------- полоска над полем ввода ----------
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) return next(e)
    const list = await read($, tasks)
    const lim = await read($, limit)

    const task = list[list.length - 1]
    const isBusy = e.props.isWorking
    const lMood = lim ? limitMood(lim.pct) : 'calm'
    const tMood = task ? taskMood(task) : 'calm'
    const limLabel = limitLabel(lim, s)
    const taskLabel = task
      ? `${isBusy ? s.running : s.last}: ${fmt(task.fresh, s)} ${s.tok}${task.limitDelta !== null ? ` · ≈${pct(task.limitDelta, s)} ${s.ofLimit}` : ''}`
      : s.none

    const hasLimitRow = showLimit && lim !== null

    if (e.surface === 'desktop') {
      const { Box, Text, Svg, Button } = $.ui.resolve(e)
      const buttons = (
        <Box flexDirection="row" gap={1}>
          <Button key="open" label={s.history} onPress={() => $.ui.open({ id: PANE, title: s.paneTitle })} />
          <Button key="hide" label={s.hide} onPress={() => update($, isHidden, () => true)} />
        </Box>
      )
      // данных пока нет — одна тихая строка вместо пустых шкал
      if (!task && !hasLimitRow)
        return (
          <Box flexDirection="row" alignItems="center" gap={1}>
            <Svg source={clawd('calm', isBusy)} alt="Clawd" width={42} height={30} isInteractive />
            <Text wrap="truncate-end" dimColor>{s.none}</Text>
            {buttons}
          </Box>
        )
      return (
        <Box flexDirection="column">
          {hasLimitRow && <Box flexDirection="row" alignItems="center" gap={1}>
            <Svg source={clawdLimit(lim ? lim.pct / 100 : 0, lMood)} alt={s.limit} width={42} height={30} isInteractive />
            <Svg source={bar(lim ? lim.pct / 100 : 0, lMood, false)} alt={limLabel} width={200} height={22} isInteractive />
            <Text wrap="truncate-end">{limLabel}</Text>
          </Box>}
          <Box flexDirection="row" alignItems="center" gap={1}>
            <Svg source={clawd(tMood, isBusy)} alt="Clawd" width={42} height={30} isInteractive />
            <Svg source={bar(task ? taskShare(task) : 0, tMood, isBusy)} alt={taskLabel} width={200} height={22} isInteractive />
            <Text wrap="truncate-end">{taskLabel}</Text>
          </Box>
          {buttons}
        </Box>
      )
    }

    const { Box, Text } = $.ui.resolve(e)
    const w = e.props.bodyColumns < 50 ? 0 : 16
    if (!task && !hasLimitRow) return <Text wrap="truncate-end" dimColor>{s.none}</Text>
    return (
      <Box flexDirection="column">
        {hasLimitRow && <Text wrap="truncate-end" color={TEXT[lMood]}>{textBar(lim ? lim.pct / 100 : 0, w)} {limLabel}</Text>}
        <Text wrap="truncate-end" color={TEXT[tMood]}>{textBar(task ? taskShare(task) : 0, w)} {taskLabel}{isBusy ? ' …' : ''}</Text>
      </Box>
    )
  })

  // ---------- панель с историей ----------
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const list = await read($, tasks)
    const lim = await read($, limit)
    const sumFresh = list.reduce((n, t) => n + t.fresh, 0)
    const sumUsd = list.reduce((n, t) => n + t.usd, 0)

    return (
      <Box flexDirection="column">
        {lim && <Text wrap="truncate-end" color={TEXT[limitMood(lim.pct)]}>{limitLabel(lim, s)}</Text>}
        <Text wrap="truncate-end" dimColor>{s.legend}</Text>
        {list.length === 0 && <Text dimColor>{s.none}</Text>}
        {[...list].reverse().map(t => (
          <Text key={t.id} wrap="truncate-end" color={TEXT[taskMood(t)]}>
            {textBar(taskShare(t), 10)} {fmt(t.fresh, s).padStart(9)}
            {t.limitDelta !== null ? ` · ${`≈${pct(t.limitDelta, s)}`.padStart(7)}` : ''} · ${t.usd.toFixed(2)} · {s.cache} {fmt(t.cached, s)}
            {t.isDone ? '' : ` · ${s.live}`}  {t.title}
          </Text>
        ))}
        <Text bold>{s.total}: {fmt(sumFresh, s)} {s.tok} · ${sumUsd.toFixed(2)} · {s.tasks} {list.length}</Text>
      </Box>
    )
  })
}
