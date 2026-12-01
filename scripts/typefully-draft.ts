// ---------------------------------------------------------------------------
// Turn the best fresh article of today's lane into a Typefully DRAFT.
//
// Never schedules, plans or publishes. Never sets a first comment (Jonas posts
// that himself). Every draft gets an independent fact-check pass in the
// scratchpad and the tag "needs-review".
//
// Env:
//   ANTHROPIC_API_KEY       required (unless DRY_RUN=1)
//   TYPEFULLY_API_KEY       required (unless DRY_RUN=1)
//   TYPEFULLY_SOCIAL_SET_ID default 346191
//   LANE                    field | phd  (default: by weekday, see DRAFT_DAYS)
//   DRY_RUN=1               print the pick and prompt, call nothing
// ---------------------------------------------------------------------------
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'
import { classifyLane, DRAFT_DAYS, LANE_LABELS, type Lane } from './lanes'
import { buildPostPrompt, buildCheckPrompt } from '../src/post-prompt'
import type { Article } from '../src/types'

const MODEL = 'claude-sonnet-5-5'
const SOCIAL_SET = Number(process.env.TYPEFULLY_SOCIAL_SET_ID || 346191)
const DRY = process.env.DRY_RUN === '1'
const MAX_AGE_DAYS: Record<Lane, number> = { field: 45, phd: 21, other: 7 }
// Court cases and scandals make poor auto-drafts; Jonas can still pick them by hand
const AUTO_SKIP = /\b(lawsuit|jury|court|harass\w*|assault|indicted|obituary|dies|died)\b/i

const root = process.cwd()
const statePath = join(root, 'public', 'typefully_pushed.json')

type Pushed = { id: string; url: string; title: string; lane: Lane; draftId: number | null; at: string }

function loadPushed(): Pushed[] {
  if (!existsSync(statePath)) return []
  try { return JSON.parse(readFileSync(statePath, 'utf-8')) } catch { return [] }
}

function pickArticle(lane: Lane, pushed: Pushed[], existingTitles: string[]): Article | null {
  const articles: Article[] = JSON.parse(readFileSync(join(root, 'public', 'articles.json'), 'utf-8'))
  const done = new Set(pushed.map((p) => p.url))
  const cutoff = Date.now() - MAX_AGE_DAYS[lane] * 86400000
  const candidates = articles
    .map((a) => ({ ...a, lane: a.lane ?? classifyLane(a.title, a.summary, a.source, a.topics) }))
    .filter((a) => a.lane === lane)
    .filter((a) => !done.has(a.url))
    .filter((a) => !AUTO_SKIP.test(a.title))
    .filter((a) => !alreadyInTypefully(a.title, existingTitles))
    .filter((a) => new Date(a.publishedAt).getTime() >= cutoff)
    // A post needs substance to check against: skip items with no abstract
    .filter((a) => (a.summary || '').length >= (lane === 'phd' ? 100 : 200))
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
  return candidates[0] ?? null
}

const STOP = new Set('the a an and or but in on at to for of with by is are was were be from as how why what which who this that these those its not no new more than when your their our does do can will about into over after'.split(' '))
function words(t: string): Set<string> {
  return new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w)))
}
// Skip papers Jonas already has as a Typefully draft, planned or published post
function alreadyInTypefully(title: string, existing: string[]): boolean {
  const a = words(title)
  return existing.some((e) => {
    const b = words(e)
    let hit = 0
    for (const w of a) if (b.has(w)) hit++
    return hit >= 3 || (a.size > 0 && hit / a.size >= 0.5)
  })
}

async function typefullyTitles(): Promise<string[]> {
  const out: string[] = []
  for (let offset = 0; offset < 150; offset += 50) {
    const res = await fetch(`https://api.typefully.com/v2/social-sets/${SOCIAL_SET}/drafts?limit=50&offset=${offset}`, {
      headers: { authorization: `Bearer ${process.env.TYPEFULLY_API_KEY}` },
    })
    if (!res.ok) throw new Error(`Typefully list ${res.status}: ${await res.text()}`)
    const data = await res.json()
    for (const d of data.results ?? []) out.push(`${d.draft_title ?? ''} ${d.preview ?? ''}`)
    if (!data.next) break
  }
  return out
}

async function claude(prompt: string, maxTokens = 16000): Promise<string> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      output_config: { effort: 'medium' },
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`)
  const data = await res.json()
  const text = (data.content ?? []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('').trim()
  if (!text) throw new Error(`Empty answer (stop_reason ${data.stop_reason})`)
  return text
}

// Mechanical rule check, so the scratchpad shows hard numbers, not model opinions
function ruleCheck(post: string): string[] {
  const issues: string[] = []
  const first = post.split('\n')[0]
  if (first.length >= 150) issues.push(`line 1 is ${first.length} characters (max 149)`)
  if (post.length < 900 || post.length > 1800) issues.push(`length ${post.length} characters (target 900 to 1,800)`)
  if (/[—–]/.test(post)) issues.push('contains an em or en dash')
  if (/\bexactly\b/i.test(post)) issues.push('contains "exactly"')
  const contraction = post.match(/\b(\w+n['’]t|(it|that|there|what|here|who|let)['’]s|\w+['’](re|ve|ll|m|d))\b/i)
  if (contraction) issues.push(`contraction "${contraction[0]}"`)
  const tags = (post.match(/#\w+/g) || []).length
  if (tags !== 3) issues.push(`${tags} hashtags (want 3)`)
  return issues
}

async function main() {
  const lane = (process.env.LANE as Lane) || DRAFT_DAYS[new Date().getUTCDay()]
  if (!lane) { console.log('No lane scheduled today. Nothing to do.'); return }

  const pushed = loadPushed()
  const existingTitles = DRY && !process.env.TYPEFULLY_API_KEY ? [] : await typefullyTitles()
  const article = pickArticle(lane, pushed, existingTitles)
  if (!article) { console.log(`No fresh ${lane} article with an abstract. Nothing drafted.`); return }
  console.log(`Lane ${lane}: [${article.relevanceScore}] ${article.title} (${article.source})`)

  const prompt = buildPostPrompt(article, lane)
  if (DRY) { console.log('\n--- DRY RUN, prompt below ---\n'); console.log(prompt); return }

  const post = await claude(prompt)
  const check = await claude(buildCheckPrompt(article, post), 8000)
  const rules = ruleCheck(post)

  const scratchpad = [
    `Auto-draft from academic-feed, ${new Date().toISOString().slice(0, 10)}. Lane: ${LANE_LABELS[lane]}. NOT checked against the full article yet: only the abstract below was available.`,
    '',
    `First comment (to paste): ${article.source}, "${article.title}" (${article.publishedAt.slice(0, 10)}): ${article.url}`,
    '',
    `Rule check: ${rules.length ? rules.join('; ') : 'passed'}`,
    '',
    'Independent check (second model pass, abstract only):',
    check,
    '',
    `Abstract used: ${article.summary}`,
    '',
    'Format: text-screenshot (add a header screenshot of the paper or article before scheduling).',
  ].join('\n')

  const res = await fetch(`https://api.typefully.com/v2/social-sets/${SOCIAL_SET}/drafts`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.TYPEFULLY_API_KEY}`,
    },
    body: JSON.stringify({
      draft_title: `AUTO ${lane === 'field' ? 'AI x Marketing' : 'PhD'}: ${article.title.slice(0, 120)} (${article.source})`,
      platforms: { linkedin: { enabled: true, posts: [{ text: post }] } },
      scratchpad_text: scratchpad,
      tags: ['needs-review', 'text-screenshot'],
    }),
  })
  if (!res.ok) throw new Error(`Typefully ${res.status}: ${await res.text()}`)
  const draft = await res.json()
  console.log(`Typefully draft created: ${draft.private_url ?? draft.id}`)

  pushed.push({ id: article.id, url: article.url, title: article.title, lane, draftId: draft.id ?? null, at: new Date().toISOString() })
  writeFileSync(statePath, JSON.stringify(pushed.slice(-300), null, 2))
}

main().catch((e) => { console.error(e); process.exit(1) })
