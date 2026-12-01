import Parser from 'rss-parser'
import { createHash } from 'crypto'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'
import { classifyLane, LANE_BOOST, AI_RE, type Lane } from './lanes'

interface Article {
  id: string
  title: string
  summary: string
  whyItMatters: string
  relevanceScore: number
  url: string
  source: string
  publishedAt: string
  scrapedAt: string
  topics: string[]
  lane: Lane
}

interface SourceMeta {
  source: string
  lastSuccess: string | null
  lastError: string | null
  articleCount: number
}

// ---------------------------------------------------------------------------
// Topic keywords – tuned for Jonas's LinkedIn audience
// ---------------------------------------------------------------------------
const TOPICS_KEYWORDS: Record<string, { keywords: string[]; weight: number; requires?: RegExp }> = {
  'PhD & PostDoc Life': {
    keywords: [
      'phd', 'doctoral', 'dissertation', 'graduate student', 'grad school', 'thesis',
      'phd student', 'phd candidate', 'postdoc', 'post-doc', 'postdoctoral',
      'early-career researcher', 'junior faculty', 'early career', 'doctoral student',
      'doctoral training', 'phd life', 'supervisor', 'supervision', 'mentoring', 'mentor',
    ],
    weight: 5,
  },
  'Academic Careers': {
    keywords: [
      'academic career', 'job market', 'tenure', 'tenure track', 'faculty',
      'leaving academia', 'alt-ac', 'academic job', 'career column', 'career advice',
      'career development', 'career transition', 'career fulfilment', 'working scientist',
      'career in science', 'publish or perish', 'adjunct', 'precari',
      'hiring committee', 'academic cv', 'academic promotion', 'scientific career',
    ],
    weight: 5,
  },
  'Research Culture': {
    keywords: [
      'academia', 'academic life', 'higher education', 'university',
      'peer review', 'research funding', 'grant', 'sabbatical',
      'teaching load', 'scholarly', 'open access', 'open science',
      'reproducibility', 'replication', 'preprint', 'research integrity',
      'misconduct', 'retraction', 'impact factor', 'research assessment',
      'work-life balance', 'burnout', 'imposter syndrome', 'academic identity',
      'research workflow', 'scientific workflow', 'research practice',
      'publishing', 'scholarly communication',
    ],
    weight: 4,
  },
  'AI & Emerging Tech': {
    keywords: [
      'artificial intelligence', 'chatgpt', 'large language model', 'llm',
      'machine learning', 'generative ai', 'ai tools', 'ai in education',
      'ai in research', 'ai in academia', 'ai plagiarism', 'ai detection',
      'deep learning', 'neural network', 'ai ethics', 'ai bias', 'ai regulation',
      'augmented reality', 'virtual reality', 'mixed reality', 'extended reality',
      'brain-computer interface', 'bci',
      'human-computer interaction', 'hci',
    ],
    weight: 4,
  },
  // Jonas's angle: AI-forward but reflected — surface critique and evidence, not hype
  'AI Hype & Critique': {
    keywords: [
      'hype', 'ai bubble', 'overhyped', 'snake oil', 'agi', 'superintelligence',
      'ai safety', 'ai risk', 'ai harms', 'big tech', 'tech industry', 'silicon valley',
      'productivity paradox', 'deskilling', 'automation', 'surveillance', 'datafication',
      'hallucination', 'benchmark', 'ai skeptic', 'scepticism',
      'skepticism', 'normal technology', 'ai literacy', 'human oversight', 'algorithmic',
    ],
    weight: 4,
    // Generic words like 'hype' or 'surveillance' only count when the piece is about AI
    requires: /\b(ai|artificial intelligence|llms?|chatgpt|generative|algorithm\w*|machine learning)\b/i,
  },
  'Education System Critique': {
    keywords: [
      'assessment', 'grading', 'grade inflation', 'exam', 'cheating', 'academic integrity',
      'plagiarism', 'ai tutor', 'chatbot tutor', 'personalised learning', 'personalized learning',
      'edtech', 'learning analytics', 'student wellbeing', 'student mental health',
      'marketisation', 'marketization', 'student as consumer', 'league table', 'university rankings',
      'casualisation', 'casualization', 'workload', 'teaching quality', 'lecture',
      'education policy', 'learning outcomes', 'critical thinking', 'skills gap',
      'ai in education', 'ai in the classroom', 'ai policy', 'ai ban',
    ],
    weight: 5,
  },
  'Higher Education': {
    keywords: [
      'higher education', 'university policy', 'college', 'campus',
      'tuition', 'enrollment', 'enrolment', 'student experience',
      'online learning', 'edtech', 'curriculum', 'pedagogy',
      'academic freedom', 'dei', 'diversity', 'inclusion',
    ],
    weight: 3,
  },
  'Human Behaviour & Cognition': {
    keywords: [
      'psychology', 'cognitive', 'decision making', 'decision-making',
      'human behaviour', 'human behavior', 'behavioural science', 'behavioral science',
      'social psychology', 'cognition', 'cognitive bias',
      'motivation', 'heuristic', 'creativity',
      'nudge', 'choice architecture', 'judgment', 'persuasion',
    ],
    weight: 3,
  },
  'Marketing & Consumer Behaviour': {
    keywords: [
      'marketing', 'consumer', 'brand', 'advertising', 'retail',
      'customer', 'purchase', 'pricing', 'sales promotion', 'product launch',
      'ai marketing', 'ai-generated ad', 'synthetic data', 'personalization', 'personalisation',
      'recommendation', 'algorithmic', 'chatbot', 'virtual influencer', 'ai agent',
      'consumer behaviour', 'consumer behavior', 'consumer psychology',
      'buyer', 'shopping', 'e-commerce', 'digital marketing',
      'social media marketing', 'influencer', 'word of mouth',
      'market research', 'segmentation', 'positioning',
      'subscription', 'loyalty', 'churn', 'satisfaction',
    ],
    weight: 4,
  },
  'Service Research': {
    keywords: [
      'service research', 'service encounter', 'service failure', 'service recovery',
      'service quality', 'service design', 'service robot', 'service employee',
      'frontline', 'frontline employee', 'customer service', 'customer experience',
      'customer journey', 'servicescape', 'self-service', 'human-ai interaction',
      'conversational agent', 'virtual assistant', 'chatbot', 'customer engagement',
    ],
    weight: 5,
  },
  'Management & Organizations': {
    keywords: [
      'management', 'organization', 'organisation', 'leadership',
      'innovation', 'entrepreneurship', 'startup', 'strategy',
      'organizational behavior', 'organisational behaviour',
      'collaboration', 'negotiation', 'decision theory',
      'corporate', 'governance', 'stakeholder', 'sustainability',
      'supply chain', 'future of work', 'workforce',
    ],
    weight: 4,
  },
  'Science Policy & Funding': {
    keywords: [
      'funding cut', 'nsf', 'nih', 'erc', 'horizon europe',
      'research policy', 'science policy', 'research budget', 'science funding',
      'research assessment', 'research evaluation', 'dora',
    ],
    weight: 3,
  },
}

// Bonus keywords that boost score
const BONUS_KEYWORDS = [
  { pattern: 'linkedin', weight: 5 },
  { pattern: 'surprising', weight: 1 },
  { pattern: 'counterintuitive', weight: 2 },
  { pattern: 'debunk', weight: 2 },
  { pattern: 'myth', weight: 1 },
  { pattern: 'europe', weight: 1 },
  { pattern: 'netherlands', weight: 3 },
  { pattern: 'dutch', weight: 3 },
  { pattern: 'maastricht', weight: 5 },
  { pattern: 'stanford', weight: 2 },
  { pattern: 'generative ai', weight: 2 },
  { pattern: 'students', weight: 1 },
]

// ---------------------------------------------------------------------------
// Exclusion patterns — reject junk before scoring
// ---------------------------------------------------------------------------
const EXCLUSION_PATTERNS = [
  /\bjob listing\b/i, /\bjob opening\b/i, /\bapply now\b/i, /\bnow hiring\b/i,
  /\bjob alert\b/i, /\bcareer fair\b/i,
  /\bregister now\b/i, /\bsave the date\b/i, /\brsvp\b/i,
  /\btable of contents\b/i, /\bissue highlights\b/i,
  /\bweekly round-?up\b/i,
]

function isExcluded(title: string, body: string): boolean {
  const text = `${title} ${body}`
  return EXCLUSION_PATTERNS.some((p) => p.test(text))
}

// ---------------------------------------------------------------------------
// RSS Feeds — verified working as of 2026-04
// ---------------------------------------------------------------------------

type FeedConfig = {
  url: string
  source: string
  /** If true, only include items mentioning top institutions in author/body */
  stanfordOnly?: boolean
  /** Cap how many items to keep from this feed (for noisy feeds like arXiv) */
  maxItems?: number
  /** Minimum relevance score to include — use for noisy general feeds */
  minScore?: number
  /** Require at least this many topic matches — use for broad feeds */
  minTopics?: number
  /** Override maxAgeDays for this feed (e.g. 90 for slow-publishing journals) */
  maxAgeDays?: number
  /** Auto-assign these topics even if keyword matching finds nothing */
  forcedTopics?: string[]
  /** Skip topic keyword matching — always include (for curated journal feeds) */
  alwaysInclude?: boolean
}

const FEEDS: FeedConfig[] = [
  // --- Primary: Nature (subject feeds that work) ---
  { url: 'https://www.nature.com/careers.rss', source: 'Nature Careers' },
  { url: 'https://www.nature.com/subjects/scientific-community.rss', source: 'Nature - Scientific Community' },
  { url: 'https://www.nature.com/subjects/peer-review.rss', source: 'Nature - Peer Review' },
  { url: 'https://www.nature.com/subjects/research-management.rss', source: 'Nature - Research Management' },
  { url: 'https://www.nature.com/subjects/publishing.rss', source: 'Nature - Publishing' },
  { url: 'https://www.nature.com/subjects/machine-learning.rss', source: 'Nature - Machine Learning' },
  { url: 'https://www.nature.com/subjects/human-behaviour.rss', source: 'Nature - Human Behaviour' },
  { url: 'https://www.nature.com/subjects/society.rss', source: 'Nature - Society' },
  { url: 'https://www.nature.com/subjects/policy.rss', source: 'Nature - Policy' },
  { url: 'https://www.nature.com/subjects/funding.rss', source: 'Nature - Funding' },
  { url: 'https://www.nature.com/subjects/lab-life.rss', source: 'Nature - Lab Life' },
  { url: 'https://www.nature.com/subjects/science-technology-and-society.rss', source: 'Nature - Science, Tech & Society' },
  { url: 'https://www.nature.com/nathumbehav.rss', source: 'Nature Human Behaviour' },
  { url: 'https://www.nature.com/nature.rss', source: 'Nature' },

  // --- Primary: Science journals ---
  { url: 'https://www.science.org/action/showFeed?type=etoc&feed=rss&jc=science', source: 'Science' },
  { url: 'https://www.science.org/action/showFeed?type=etoc&feed=rss&jc=sciadv', source: 'Science Advances', maxItems: 10, minScore: 12 },
  { url: 'https://www.pnas.org/action/showFeed?type=etoc&feed=rss&jc=pnas', source: 'PNAS', maxItems: 10, minScore: 12 },

  // --- Primary: Top Marketing journals (wide date window — these publish monthly) ---
  { url: 'https://journals.sagepub.com/action/showFeed?ui=0&mi=ehikzz&ai=2b4&jc=jmxa&type=etoc&feed=rss', source: 'Journal of Marketing', maxAgeDays: 90, alwaysInclude: true, forcedTopics: ['Marketing & Consumer Behaviour'] },
  { url: 'https://journals.sagepub.com/action/showFeed?ui=0&mi=ehikzz&ai=2b4&jc=mrja&type=etoc&feed=rss', source: 'Journal of Marketing Research', maxAgeDays: 90, alwaysInclude: true, forcedTopics: ['Marketing & Consumer Behaviour'] },
  { url: 'https://pubsonline.informs.org/action/showFeed?type=etoc&feed=rss&jc=mksc', source: 'Marketing Science', maxAgeDays: 90, alwaysInclude: true, forcedTopics: ['Marketing & Consumer Behaviour'] },
  { url: 'https://link.springer.com/search.rss?search-within=Journal&facet-journal-id=11747&query=*', source: 'J. of the Acad. of Marketing Science', maxAgeDays: 90, alwaysInclude: true, forcedTopics: ['Marketing & Consumer Behaviour'] },

  // --- Marketing practice (trade press — keep only items that hit topics hard) ---
  { url: 'https://www.marketingweek.com/feed/', source: 'Marketing Week', minScore: 10 },

  // --- Primary: Top Management journals ---
  { url: 'https://pubsonline.informs.org/action/showFeed?type=etoc&feed=rss&jc=mnsc', source: 'Management Science', maxItems: 20, minScore: 8 },
  { url: 'https://pubsonline.informs.org/action/showFeed?type=etoc&feed=rss&jc=orsc', source: 'Organization Science' },
  { url: 'https://journals.aom.org/action/showFeed?type=etoc&feed=rss&jc=amj', source: 'Academy of Management Journal' },
  { url: 'https://journals.aom.org/action/showFeed?type=etoc&feed=rss&jc=amr', source: 'Academy of Management Review' },
  { url: 'https://journals.sagepub.com/action/showFeed?ui=0&mi=ehikzz&ai=2b4&jc=asqa&type=etoc&feed=rss', source: 'Administrative Science Quarterly' },

  // --- Primary: Practitioner-academic bridge ---
  { url: 'https://sloanreview.mit.edu/feed/', source: 'MIT Sloan Management Review' },

  // --- Reflective AI voices (critical + pragmatic, not hype) ---
  { url: 'https://www.normaltech.ai/feed', source: 'AI as Normal Technology', forcedTopics: ['AI Hype & Critique'], alwaysInclude: true },
  { url: 'https://garymarcus.substack.com/feed', source: 'Gary Marcus', forcedTopics: ['AI Hype & Critique'], alwaysInclude: true, maxItems: 3 },
  { url: 'https://www.oneusefulthing.org/feed', source: 'One Useful Thing (Mollick)', forcedTopics: ['AI & Emerging Tech'], alwaysInclude: true },
  { url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed', source: 'MIT Technology Review - AI', minScore: 10 },

  // --- Critical perspectives on education & edtech ---
  { url: 'https://codeactsineducation.wordpress.com/feed/', source: 'Code Acts in Education (Williamson)', maxAgeDays: 60, forcedTopics: ['Education System Critique'], alwaysInclude: true },
  { url: 'https://2ndbreakfast.audreywatters.com/rss/', source: 'Second Breakfast (Audrey Watters)', forcedTopics: ['Education System Critique'], alwaysInclude: true, maxItems: 3 },
  { url: 'https://hechingerreport.org/feed/', source: 'The Hechinger Report', minScore: 8 },
  { url: 'https://www.edsurge.com/articles_rss', source: 'EdSurge', minScore: 12 },
  { url: 'https://blogs.lse.ac.uk/impactofsocialsciences/feed/', source: 'LSE Impact Blog' },

  // --- Secondary: arXiv (tightly capped, institution-filtered) ---
  { url: 'https://rss.arxiv.org/rss/cs.AI', source: 'arXiv - AI', stanfordOnly: true, maxItems: 5 },
  { url: 'https://rss.arxiv.org/rss/cs.HC', source: 'arXiv - Human-Computer Interaction', stanfordOnly: true, maxItems: 5 },
  { url: 'https://rss.arxiv.org/rss/cs.CY', source: 'arXiv - Computers & Society', stanfordOnly: true, maxItems: 5 },
  { url: 'https://rss.arxiv.org/rss/econ.GN', source: 'arXiv - Economics', stanfordOnly: true, maxItems: 5 },

  // --- Secondary: Higher Ed publications (US) ---
  { url: 'https://www.insidehighered.com/rss.xml', source: 'Inside Higher Ed', minScore: 12 },
  { url: 'https://www.highereddive.com/feeds/news/', source: 'Higher Ed Dive', minScore: 12 },

  // --- Secondary: Higher Ed publications (Europe) ---
  { url: 'https://www.theguardian.com/education/higher-education/rss', source: 'The Guardian - Higher Education' },
  { url: 'https://www.theguardian.com/science/rss', source: 'The Guardian - Science', minScore: 8 },
  { url: 'https://wonkhe.com/feed/', source: 'Wonkhe' },

  // --- Secondary: Research institutions ---
  { url: 'https://knowledge.wharton.upenn.edu/feed/', source: 'Knowledge at Wharton' },

  // --- PhD and postdoc lane (added Dec 2026; the lane was starved) ---
  { url: 'https://www.nature.com/subjects/careers.rss', source: 'Nature - Careers', maxAgeDays: 21 },
  { url: 'https://thesiswhisperer.com/feed/', source: 'The Thesis Whisperer', maxAgeDays: 30, forcedTopics: ['PhD & PostDoc Life'], alwaysInclude: true },
  { url: 'https://researchwhisperer.org/feed/', source: 'The Research Whisperer', maxAgeDays: 30, forcedTopics: ['Academic Careers'], alwaysInclude: true },
  { url: 'https://patthomson.net/feed/', source: 'Patter (Pat Thomson)', maxAgeDays: 30, forcedTopics: ['PhD & PostDoc Life'], alwaysInclude: true, maxItems: 3 },

  // --- Secondary: Retraction Watch ---
  { url: 'https://retractionwatch.com/feed/', source: 'Retraction Watch' },

  // --- Secondary: Working papers ---
  { url: 'https://www.nber.org/rss/new.xml', source: 'NBER Working Papers' },
]

// Institutions to match for arXiv Stanford-only filter
const INSTITUTION_PATTERNS = [
  /\bstanford\b/i,
  /\bmit\b/i,
  /\bharvard\b/i,
  /\boxford\b/i,
  /\bcambridge\b/i,
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function stripAuthorBios(text: string): string {
  return text
    .replace(/\b(professor|lecturer|researcher|postdoc|post-doc|phd candidate|phd student|doctoral candidate) (of|in|at|for) [^.]+\./gi, '')
    .replace(/\b(assistant|associate|full|emeritus|adjunct) professor\b[^.]*\./gi, '')
    .replace(/\bUniversity of [A-Z][^.]+\./g, '')
}

// Word-boundary match: plain substring matching tagged 'commerce' as ERC funding and
// 'imagine' as AGI. Short keywords must match whole words; longer ones may be stems.
const keywordRegexCache = new Map<string, RegExp>()
function hasKeyword(text: string, kw: string): boolean {
  let re = keywordRegexCache.get(kw)
  if (!re) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    re = new RegExp(`\\b${escaped}${kw.length <= 4 ? '\\b' : ''}`)
    keywordRegexCache.set(kw, re)
  }
  return re.test(text)
}

function matchTopics(title: string, body: string): { topics: string[]; score: number } {
  const lowerTitle = title.toLowerCase()
  const lowerBody = stripAuthorBios(body).toLowerCase()
  const matched: string[] = []
  let score = 0

  for (const [topic, config] of Object.entries(TOPICS_KEYWORDS)) {
    if (config.requires && !config.requires.test(`${lowerTitle} ${lowerBody}`)) continue
    const titleMatches = config.keywords.filter((kw) => hasKeyword(lowerTitle, kw)).length
    const bodyMatches = config.keywords.filter((kw) => hasKeyword(lowerBody, kw)).length

    if (titleMatches > 0 || bodyMatches >= 2) {
      matched.push(topic)
      score += config.weight * (titleMatches * 3 + bodyMatches)
    }
  }

  const fullLower = `${lowerTitle} ${lowerBody}`
  for (const bonus of BONUS_KEYWORDS) {
    if (fullLower.includes(bonus.pattern)) {
      score += bonus.weight
    }
  }

  return { topics: matched, score }
}

const MARKETING_JOURNAL_SOURCES = [
  'Journal of Marketing', 'Journal of Marketing Research', 'Marketing Science',
  'J. of the Acad. of Marketing Science', 'Journal of Consumer Research',
  'Journal of Consumer Psychology', 'Intl. Journal of Research in Marketing', 'Journal of Retailing',
  'Journal of Service Research', 'Journal of Service Management', 'Journal of Interactive Marketing',
  'Psychology & Marketing', 'Journal of Business Research', 'Marketing Letters',
]

function generateWhyItMatters(topics: string[], source: string): string {
  // Marketing journal papers always get the marketing label
  if (MARKETING_JOURNAL_SOURCES.includes(source))
    return 'Marketing research — directly relevant to your field and audience.'

  if (topics.includes('Service Research'))
    return 'Service research: where AI meets customers and frontline staff.'
  if (topics.includes('Education System Critique'))
    return 'Where education is heading (or failing) — room for a critical, evidence-based take.'
  if (topics.includes('AI Hype & Critique'))
    return 'AI claims vs. evidence — fits your AI-forward-but-reflected angle.'
  if (topics.includes('PhD & PostDoc Life'))
    return 'Early-career academic life — resonates strongly with your LinkedIn audience.'
  if (topics.includes('Academic Careers'))
    return 'Academic career navigation — high engagement topic on LinkedIn.'
  if (topics.includes('Research Culture'))
    return 'Research culture and how academia works — always gets engagement.'
  if (topics.includes('AI & Emerging Tech'))
    return 'AI/tech development with academic implications — trending topic.'
  if (topics.includes('Higher Education'))
    return 'Higher education trends — relevant to your academic audience.'
  if (topics.includes('Human Behaviour & Cognition'))
    return 'Behavioural science finding — the kind of insight that performs well on LinkedIn.'
  if (topics.includes('Marketing & Consumer Behaviour'))
    return 'Marketing research — directly relevant to your field and audience.'
  if (topics.includes('Management & Organizations'))
    return 'Management/org science — cross-disciplinary relevance for business school audience.'
  if (topics.includes('Science Policy & Funding'))
    return 'Policy shaping funding and careers — affects every academic.'
  return `${topics.join(', ')}.`
}

function makeId(url: string): string {
  return createHash('md5').update(url).digest('hex').slice(0, 12)
}

function cleanHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function hasVerifiableDate(item: Parser.Item): boolean {
  if (!item.pubDate && !item.isoDate) return false
  const d = new Date(item.pubDate || item.isoDate || '')
  return !isNaN(d.getTime())
}

function getPublishedDate(item: Parser.Item): Date {
  return new Date(item.pubDate || item.isoDate || '')
}

// ---------------------------------------------------------------------------
// Scrape a single feed
// ---------------------------------------------------------------------------
async function scrapeFeed(
  feedConfig: FeedConfig,
  parser: Parser,
  maxAgeDays: number,
): Promise<Article[]> {
  try {
    const feed = await parser.parseURL(feedConfig.url)
    const now = new Date()
    const effectiveMaxAge = feedConfig.maxAgeDays ?? maxAgeDays
    const cutoff = new Date(now.getTime() - effectiveMaxAge * 24 * 60 * 60 * 1000)

    const articles: Article[] = []

    for (const item of feed.items || []) {
      if (!item.title || !item.link) continue

      // Strict date verification
      if (!hasVerifiableDate(item)) continue
      const pubDate = getPublishedDate(item)
      if (pubDate < cutoff || pubDate > now) continue

      const rawBody = item.contentSnippet || item.content || item.summary || ''
      const title = cleanHtml(item.title)
      const body = cleanHtml(rawBody)

      // Institution filter for noisy arXiv feeds
      if (feedConfig.stanfordOnly) {
        const authorField = item.creator || (item as Record<string, string>)['dc:creator'] || ''
        const searchText = `${authorField} ${rawBody}`
        const matchesInstitution = INSTITUTION_PATTERNS.some((p) => p.test(searchText))
        if (!matchesInstitution) continue
      }

      // Exclusion rules
      if (isExcluded(title, body)) continue

      let { topics, score: baseScore } = matchTopics(title, body)

      // For curated journal feeds: add forced topics and always include
      if (feedConfig.forcedTopics) {
        for (const ft of feedConfig.forcedTopics) {
          if (!topics.includes(ft)) topics.push(ft)
        }
      }
      if (feedConfig.alwaysInclude && topics.length === 0) {
        topics = feedConfig.forcedTopics ? [...feedConfig.forcedTopics] : ['Marketing & Consumer Behaviour']
        baseScore = Math.max(baseScore, 5)
      }
      if (topics.length === 0) continue

      // Strict filtering for noisy general feeds (e.g. The Conversation)
      if (feedConfig.minTopics && topics.length < feedConfig.minTopics) continue
      if (feedConfig.minScore && baseScore < feedConfig.minScore) continue

      // Source-level score adjustments
      const isArxiv = feedConfig.source.startsWith('arXiv')
      let score = baseScore

      // Boost priority sources (Nature, Science, Higher Ed, Marketing journals)
      const PRIORITY_SOURCES = [
        'Nature', 'Nature Careers', 'Nature Human Behaviour',
        'Nature - Scientific Community', 'Nature - Peer Review',
        'Nature - Research Management', 'Nature - Publishing',
        'Nature - Machine Learning', 'Nature - Human Behaviour',
        'Nature - Society', 'Nature - Policy', 'Nature - Funding',
        'Nature - Lab Life', 'Nature - Science, Tech & Society',
        'Science', 'Science Advances', 'PNAS',
        'Inside Higher Ed', 'Higher Ed Dive',
        'The Guardian - Higher Education', 'Wonkhe',
        'Journal of Marketing', 'Journal of Marketing Research', 'Marketing Science',
        'J. of the Acad. of Marketing Science', 'Journal of Consumer Research',
        'AI as Normal Technology', 'Code Acts in Education (Williamson)', 'LSE Impact Blog',
      ]
      if (PRIORITY_SOURCES.includes(feedConfig.source)) score += 15

      // Penalize arXiv to prevent domination
      if (isArxiv) score = Math.round(score * 0.6)
      if (isArxiv && /stanford/i.test(rawBody)) score += 5

      const lane = classifyLane(title, body, feedConfig.source, topics)
      score += LANE_BOOST[lane]

      const summary = body.slice(0, 1500)

      articles.push({
        id: makeId(item.link),
        title,
        summary,
        whyItMatters: generateWhyItMatters(topics, feedConfig.source),
        relevanceScore: score,
        url: item.link,
        source: feedConfig.source,
        publishedAt: pubDate.toISOString(),
        scrapedAt: now.toISOString(),
        topics,
        lane,
      })
    }

    // Cap noisy feeds
    if (feedConfig.maxItems && articles.length > feedConfig.maxItems) {
      articles.sort((a, b) => b.relevanceScore - a.relevanceScore)
      articles.length = feedConfig.maxItems
    }

    console.log(`  ${feedConfig.source}: ${articles.length} relevant articles`)
    return articles
  } catch (err) {
    console.error(`  ${feedConfig.source}: FAILED - ${(err as Error).message}`)
    return []
  }
}

// ---------------------------------------------------------------------------
// Crossref-based scraper for journals with blocked RSS (e.g. JCR)
// ---------------------------------------------------------------------------
interface CrossrefJournal {
  issn: string
  source: string
  forcedTopics: string[]
  /** Keep only items whose title or abstract is about AI (for high-volume journals) */
  requireAI?: boolean
  /** How many recent works to request (default 20) */
  rows?: number
}

const CROSSREF_JOURNALS: CrossrefJournal[] = [
  { issn: '0093-5301', source: 'Journal of Consumer Research', forcedTopics: ['Marketing & Consumer Behaviour'] },
  { issn: '1057-7408', source: 'Journal of Consumer Psychology', forcedTopics: ['Marketing & Consumer Behaviour'] },
  { issn: '0167-8116', source: 'Intl. Journal of Research in Marketing', forcedTopics: ['Marketing & Consumer Behaviour'] },
  { issn: '0022-4359', source: 'Journal of Retailing', forcedTopics: ['Marketing & Consumer Behaviour'] },
  // Service research and AI-in-marketing outlets (added Dec 2026)
  { issn: '1094-6705', source: 'Journal of Service Research', forcedTopics: ['Service Research'] },
  { issn: '1757-5818', source: 'Journal of Service Management', forcedTopics: ['Service Research'] },
  { issn: '1094-9968', source: 'Journal of Interactive Marketing', forcedTopics: ['Marketing & Consumer Behaviour'] },
  { issn: '0923-0645', source: 'Marketing Letters', forcedTopics: ['Marketing & Consumer Behaviour'] },
  // High-volume journals: keep only papers that are about AI
  { issn: '0742-6046', source: 'Psychology & Marketing', forcedTopics: ['Marketing & Consumer Behaviour'], requireAI: true },
  { issn: '0148-2963', source: 'Journal of Business Research', forcedTopics: ['Marketing & Consumer Behaviour'], requireAI: true, rows: 60 },
]

/** Returns null on HTTP 429 so the caller can retry once */
async function scrapeCrossref(journal: CrossrefJournal, maxAgeDays: number): Promise<Article[] | null> {
  try {
    const url = `https://api.crossref.org/journals/${journal.issn}/works?rows=${journal.rows ?? 20}&sort=published&order=desc&select=title,published-online,published-print,issued,URL,abstract`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'AcademicFeed/2.0 (mailto:j.heller@maastrichtuniversity.nl)' },
    })
    if (res.status === 429) { console.error(`  ${journal.source}: HTTP 429, will retry once`); return null }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json() as { message: { items: Array<{ title?: string[]; URL?: string; abstract?: string; 'published-online'?: { 'date-parts': number[][] }; 'published-print'?: { 'date-parts': number[][] }; issued?: { 'date-parts': number[][] } }> } }

    const now = new Date()
    const cutoff = new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000)
    const articles: Article[] = []

    for (const item of data.message.items) {
      // SAGE prefixes ahead-of-print papers with "EXPRESS:"
      const title = item.title?.[0] ? cleanHtml(item.title[0]).replace(/^EXPRESS:\s*/i, '') : undefined
      const link = item.URL
      if (!title || !link) continue

      // Elsevier journals often only deposit print/issued dates
      const dateParts = (item['published-online'] ?? item['published-print'] ?? item.issued)?.['date-parts']?.[0]
      if (!dateParts || dateParts.length < 2) continue
      const pubDate = new Date(dateParts[0], dateParts[1] - 1, dateParts[2] ?? 1)
      if (pubDate < cutoff || pubDate > now) continue

      const rawAbstract = item.abstract || ''
      const body = cleanHtml(rawAbstract)
      if (journal.requireAI && !AI_RE.test(`${title} ${body}`)) continue

      let { topics, score: baseScore } = matchTopics(title, body)
      for (const ft of journal.forcedTopics) {
        if (!topics.includes(ft)) topics.push(ft)
      }
      if (topics.length === 0) topics = [...journal.forcedTopics]
      baseScore = Math.max(baseScore, 5)

      // Apply priority source boost
      baseScore += 15

      const lane = classifyLane(title, body, journal.source, topics)
      baseScore += LANE_BOOST[lane]

      articles.push({
        id: makeId(link),
        title,
        summary: body.slice(0, 1500),
        whyItMatters: generateWhyItMatters(topics, journal.source),
        relevanceScore: baseScore,
        url: link,
        source: journal.source,
        publishedAt: pubDate.toISOString(),
        scrapedAt: now.toISOString(),
        topics,
        lane,
      })
    }

    console.log(`  ${journal.source}: ${articles.length} relevant articles (Crossref)`)
    return articles
  } catch (err) {
    console.error(`  ${journal.source}: FAILED - ${(err as Error).message}`)
    return []
  }
}

// ---------------------------------------------------------------------------
// Deduplication — keep the highest-scored version of duplicate stories
// ---------------------------------------------------------------------------
function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractKeywords(title: string): Set<string> {
  const stopwords = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'can', 'this', 'that', 'these', 'those', 'it', 'its', 'not', 'no', 'from', 'as', 'how', 'why', 'what', 'which', 'who', 'whom', 'new', 'more', 'than'])
  return new Set(
    normalizeTitle(title)
      .split(' ')
      .filter((w) => w.length > 2 && !stopwords.has(w))
  )
}

function keywordOverlap(a: Set<string>, b: Set<string>): number {
  let overlap = 0
  for (const word of a) {
    if (b.has(word)) overlap++
  }
  const smaller = Math.min(a.size, b.size)
  return smaller > 0 ? overlap / smaller : 0
}

function deduplicateByContent(articles: Article[]): Article[] {
  // Sort by score descending so we keep the highest-scored version
  const sorted = [...articles].sort((a, b) => b.relevanceScore - a.relevanceScore)
  const kept: Article[] = []
  const keptKeywords: Set<string>[] = []

  for (const article of sorted) {
    const keywords = extractKeywords(article.title)
    // Check if this article is a duplicate of any already-kept article
    const isDuplicate = keptKeywords.some((existing) => keywordOverlap(keywords, existing) >= 0.6)
    if (!isDuplicate) {
      kept.push(article)
      keptKeywords.push(keywords)
    }
  }

  return kept
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Source reliability tracking
// ---------------------------------------------------------------------------
function loadSourceMeta(): Record<string, SourceMeta> {
  const metaPath = join(process.cwd(), 'public', 'sources_meta.json')
  if (existsSync(metaPath)) {
    try {
      const data = JSON.parse(readFileSync(metaPath, 'utf-8'))
      const result: Record<string, SourceMeta> = {}
      for (const m of data) result[m.source] = m
      return result
    } catch {
      return {}
    }
  }
  return {}
}

function saveSourceMeta(meta: Record<string, SourceMeta>) {
  const metaPath = join(process.cwd(), 'public', 'sources_meta.json')
  writeFileSync(metaPath, JSON.stringify(Object.values(meta), null, 2))
}

async function main() {
  console.log('Scraping academic feeds...\n')

  const parser = new Parser({
    timeout: 15000,
    headers: {
      'User-Agent': 'AcademicFeed/2.0 (personal research tool)',
      'Accept': 'application/rss+xml, application/xml, text/xml, */*',
    },
  })

  const sourceMeta = loadSourceMeta()

  // Phase 1: scrape with preferred window (override via CLI: --days 30)
  const daysArg = process.argv.find((a) => a.startsWith('--days='))
  const customDays = daysArg ? parseInt(daysArg.split('=')[1], 10) : null
  const PREFERRED_DAYS = customDays || 5
  const EXPANDED_DAYS = customDays || 7

  // Scrape in batches of 8 to avoid rate limiting
  const BATCH_SIZE = 8
  let results: PromiseSettledResult<Article[]>[] = []
  for (let i = 0; i < FEEDS.length; i += BATCH_SIZE) {
    const batch = FEEDS.slice(i, i + BATCH_SIZE)
    const batchResults = await Promise.allSettled(
      batch.map((feed) => scrapeFeed(feed, parser, PREFERRED_DAYS)),
    )
    results.push(...batchResults)
  }

  // Scrape Crossref journals (JCR, etc.)
  // Sequential with a pause: Crossref answers 429 when ten journals arrive at once
  const crossrefResults: PromiseSettledResult<Article[]>[] = []
  for (const j of CROSSREF_JOURNALS) {
    let res = await scrapeCrossref(j, 90)
    if (res === null) { await new Promise((r) => setTimeout(r, 5000)); res = await scrapeCrossref(j, 90) }
    crossrefResults.push({ status: 'fulfilled', value: res ?? [] })
    await new Promise((r) => setTimeout(r, 1500))
  }

  // Track source reliability
  const now = new Date().toISOString()
  for (const cr of crossrefResults) {
    if (cr.status === 'fulfilled') {
      for (const a of cr.value) {
        if (!sourceMeta[a.source]) sourceMeta[a.source] = { source: a.source, lastSuccess: null, lastError: null, articleCount: 0 }
        sourceMeta[a.source].lastSuccess = now
        sourceMeta[a.source].articleCount = cr.value.length
      }
    }
  }
  results.forEach((r, i) => {
    const source = FEEDS[i].source
    if (!sourceMeta[source]) {
      sourceMeta[source] = { source, lastSuccess: null, lastError: null, articleCount: 0 }
    }
    if (r.status === 'fulfilled' && r.value.length >= 0) {
      sourceMeta[source].lastSuccess = now
      sourceMeta[source].articleCount = r.value.length
    }
    if (r.status === 'rejected') {
      sourceMeta[source].lastError = now
    }
  })

  let allArticles = results.flatMap((r) =>
    r.status === 'fulfilled' ? r.value : [],
  )

  // Add Crossref articles
  for (const cr of crossrefResults) {
    if (cr.status === 'fulfilled') allArticles.push(...cr.value)
  }

  // Deduplicate by URL
  const seenUrls = new Set<string>()
  allArticles = allArticles.filter((a) => {
    if (seenUrls.has(a.id)) return false
    seenUrls.add(a.id)
    return true
  })

  // Content-level dedup
  allArticles = deduplicateByContent(allArticles)

  // Phase 2: if fewer than 10 strong items, expand to 7 days
  if (allArticles.length < 10) {
    console.log(`\nOnly ${allArticles.length} items in 5-day window — expanding to 7 days...\n`)

    results = []
    for (let i = 0; i < FEEDS.length; i += BATCH_SIZE) {
      const batch = FEEDS.slice(i, i + BATCH_SIZE)
      const batchResults = await Promise.allSettled(
        batch.map((feed) => scrapeFeed(feed, parser, EXPANDED_DAYS)),
      )
      results.push(...batchResults)
    }

    const expandedArticles = results.flatMap((r) =>
      r.status === 'fulfilled' ? r.value : [],
    )

    for (const a of expandedArticles) {
      if (!seenUrls.has(a.id)) {
        seenUrls.add(a.id)
        allArticles.push(a)
      }
    }

    allArticles = deduplicateByContent(allArticles)
  }

  // Sort by relevance then date
  allArticles.sort((a, b) => {
    if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
  })

  // Source diversity: cap arXiv at 30% of total feed
  const totalNonArxiv = allArticles.filter((a) => !a.source.startsWith('arXiv')).length
  const maxArxiv = Math.max(10, Math.round(totalNonArxiv * 0.43)) // ~30% of final mix
  const arxivCount = { current: 0 }
  allArticles = allArticles.filter((a) => {
    if (!a.source.startsWith('arXiv')) return true
    arxivCount.current++
    return arxivCount.current <= maxArxiv
  })

  // Load existing articles to preserve history
  const outPath = join(process.cwd(), 'public', 'articles.json')
  let existing: Article[] = []
  if (existsSync(outPath)) {
    try {
      existing = JSON.parse(readFileSync(outPath, 'utf-8'))
    } catch {
      // ignore
    }
  }

  // Merge: new articles take priority, keep old ones up to retention window
  const retentionDays = customDays || 14
  const retentionCutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)
  const existingById = new Map(existing.map((a: Article) => [a.id, a]))
  for (const article of allArticles) {
    existingById.set(article.id, article)
  }
  const merged = Array.from(existingById.values())
    .filter((a: Article) => new Date(a.scrapedAt || a.publishedAt) >= retentionCutoff)
    .sort((a: Article, b: Article) => {
      if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore
      return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
    })

  writeFileSync(outPath, JSON.stringify(merged, null, 2))

  // Show top 10
  const top = merged.slice(0, 10)
  if (top.length === 0) {
    console.log('\nNo qualifying new items today.')
  } else {
    console.log(`\n--- TOP ${top.length} PICKS ---`)
    top.forEach((a: Article, i: number) => {
      console.log(`${i + 1}. [score:${a.relevanceScore}] ${a.title}`)
      console.log(`   ${a.source} · ${new Date(a.publishedAt).toLocaleDateString('en-GB')}`)
      console.log(`   ${a.topics.join(', ')}`)
      console.log(`   → ${a.whyItMatters}`)
      console.log()
    })
  }

  // Save source reliability data
  saveSourceMeta(sourceMeta)

  console.log(`Done! ${allArticles.length} new articles, ${merged.length} total in feed.`)
}

main().then(() => process.exit(0)).catch(() => process.exit(1))
