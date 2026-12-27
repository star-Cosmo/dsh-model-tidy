/**
 * Checks the host half's catalogue ordering.
 *
 * The composer's picker reads the catalogue the host enumerates, so the saved
 * arrangement must be applied *there* — these assertions pin the rule the
 * settings page's arrows and the picker now share: arranged ids repositioned,
 * everything else trailing in host order, and a later-registered model never
 * displacing an arrangement.
 */
import { fileURLToPath } from 'node:url'

const plugin = await import(new URL('../lib/index.js', import.meta.url).href)

let failures = 0
function check(label, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` — ${detail}`}`)
  if (!ok) failures += 1
}

/** A catalogue double: models live on the instance, listModels on the prototype. */
function makeCatalogue(seed) {
  class FakeLlm {
    async listModels(provider) {
      return (seed[provider] ?? []).map(model => ({ ...model }))
    }
  }
  return new FakeLlm()
}

/** The volatile field wrapper the loader hands to `apply`. */
const live = rows => ({ get: () => rows })

/** A minimal plugin context; effects are collected so they can be disposed. */
function makeCtx(llm) {
  const disposers = []
  return {
    llm,
    fiber: {},
    disposers,
    inject: () => {},
    effect: fn => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }
}

const ids = rows => rows.map(row => row.id)
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want)

const seed = {
  workbuddy: [
    { id: 'alpha', name: 'alpha' },
    { id: 'bravo', name: 'bravo' },
    { id: 'charlie', name: 'charlie' },
    { id: 'delta', name: 'delta' },
  ],
  gemini: [{ id: 'alpha', name: 'alpha' }],
}

// ── pure function ───────────────────────────────────────────────────────────
{
  const rows = seed.workbuddy.map(model => ({ ...model }))
  check('未排序时原样返回', plugin.orderModels(rows, []) === rows)
  check(
    '按保存顺序重排',
    same(ids(plugin.orderModels(rows, ['charlie', 'alpha', 'delta', 'bravo'])), ['charlie', 'alpha', 'delta', 'bravo']),
  )
  check(
    '未排列的保持宿主顺序排在后面',
    same(ids(plugin.orderModels(rows, ['delta'])), ['delta', 'alpha', 'bravo', 'charlie']),
  )
  check(
    '保存里不存在的 id 被跳过',
    same(ids(plugin.orderModels(rows, ['bravo', 'ghost', 'alpha'])), ['bravo', 'alpha', 'charlie', 'delta']),
  )
  check(
    '重复 id 只取首个名次',
    same(ids(plugin.orderModels(rows, ['charlie', 'charlie', 'alpha'])), ['charlie', 'alpha', 'bravo', 'delta']),
  )
  check('不修改输入数组', same(ids(rows), ['alpha', 'bravo', 'charlie', 'delta']))
  check('空列表原样返回', plugin.orderModels([], ['alpha']).length === 0)
}

// ── wrapper applies the saved arrangement ───────────────────────────────────
{
  const llm = makeCatalogue(seed)
  const ctx = makeCtx(llm)
  plugin.apply(ctx, {
    hidden: live([]),
    renamed: live([]),
    order: live([{ provider: 'workbuddy', models: ['delta', 'bravo'] }]),
    providerOrder: live([]),
    providerRenamed: live([]),
  })
  check(
    '包装器按保存顺序返回',
    same(ids(await llm.listModels('workbuddy')), ['delta', 'bravo', 'alpha', 'charlie']),
  )
  check('未排序的渠道不受影响', same(ids(await llm.listModels('gemini')), ['alpha']))
}

// ── order composes with hiding and renaming ─────────────────────────────────
{
  const llm = makeCatalogue(seed)
  const ctx = makeCtx(llm)
  plugin.apply(ctx, {
    hidden: live([{ provider: 'workbuddy', model: 'bravo', name: 'bravo' }]),
    renamed: live([
      { provider: 'workbuddy', model: 'delta', alias: 'Δ', suffix: '' },
    ]),
    order: live([{ provider: 'workbuddy', models: ['charlie', 'bravo', 'delta'] }]),
    providerOrder: live([]),
    providerRenamed: live([]),
  })
  const rows = await llm.listModels('workbuddy')
  check('隐藏后顺序作用于剩余行', same(ids(rows), ['charlie', 'delta', 'alpha']))
  check('改名随顺序一起生效', rows[1].name === 'Δ')
}

// ── a later-registered model trails the arrangement ─────────────────────────
{
  const seedGrowing = {
    workbuddy: [
      { id: 'alpha', name: 'alpha' },
      { id: 'bravo', name: 'bravo' },
    ],
  }
  const llm = makeCatalogue(seedGrowing)
  const ctx = makeCtx(llm)
  plugin.apply(ctx, {
    hidden: live([]),
    renamed: live([]),
    order: live([{ provider: 'workbuddy', models: ['bravo', 'alpha'] }]),
    providerOrder: live([]),
    providerRenamed: live([]),
  })
  check(
    '新模型排在已排列项之后',
    same(ids(await llm.listModels('workbuddy')), ['bravo', 'alpha']),
  )
  seedGrowing.workbuddy.push({ id: 'echo', name: 'echo' })
  check(
    '上游新增的模型不插入排列中间',
    same(ids(await llm.listModels('workbuddy')), ['bravo', 'alpha', 'echo']),
  )
}

// ── teardown still restores the catalogue exactly ───────────────────────────
{
  const llm = makeCatalogue(seed)
  const ctx = makeCtx(llm)
  plugin.apply(ctx, {
    hidden: live([]),
    renamed: live([]),
    order: live([{ provider: 'workbuddy', models: ['delta'] }]),
    providerOrder: live([]),
    providerRenamed: live([]),
  })
  for (const dispose of ctx.disposers) dispose()
  check('卸载后回到目录顺序', same(ids(await llm.listModels('workbuddy')), ['alpha', 'bravo', 'charlie', 'delta']))
}

console.log(failures === 0 ? '\n=== Host 排序验证通过 ===' : `\n=== ${failures} 项失败 ===`)
process.exitCode = failures === 0 ? 0 : 1
