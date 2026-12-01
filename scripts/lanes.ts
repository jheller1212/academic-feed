// ---------------------------------------------------------------------------
// Content lanes for Jonas's LinkedIn strategy (Dec 2026)
//
//   field  = AI in marketing, consumer behaviour and service research. Lead lane:
//            he is a marketing scientist first, so this lane gets two of three slots.
//   phd    = PhD and postdoc life, academic careers, early-career pay and funding.
//            Secondary lane: one of three slots, never the identity.
//   other  = everything else the feed finds (higher ed news, AI in teaching,
//            management, general science). Shown in the UI, never auto-drafted.
// ---------------------------------------------------------------------------

export type Lane = 'field' | 'phd' | 'other'

export const LANE_LABELS: Record<Lane, string> = {
  field: 'AI x Marketing / CB / Service',
  phd: 'PhD & Postdoc',
  other: 'Other',
}

// AI has to be the subject, not a passing word
export const AI_RE =
  /\b(ai|a\.i\.|artificial intelligence|llms?|large language models?|chatgpt|gpt-?\d|claude|gemini|generative|genai|gen ai|machine learning|algorithm\w*|chatbots?|ai agents?|agentic|conversational agents?|virtual assistants?|service robots?|robots?|synthetic (data|respondents|participants|consumers)|deepfakes?|virtual influencers?|avatars?|augmented reality|virtual reality|mixed reality|recommender systems?)\b/i

// Marketing, consumer behaviour and service research vocabulary
export const FIELD_RE =
  /\b(marketing|marketers?|consumers?|consumption|customers?|brands?|branding|advertis\w*|ads?|retail\w*|shopp\w*|purchas\w*|pricing|prices?|e-?commerce|persuasion|word of mouth|(online|product|customer|consumer) reviews?|influencers?|loyalty|service (research|encounters?|failures?|recovery|employees?|robots?|quality|design)|frontline|customer (experience|service|journey|engagement)|servicescape|self-service|consumer (behaviou?r|psychology|research|trust|decision\w*)|willingness to pay)\b/i

// PhD and postdoc lane vocabulary (early career only, not higher ed in general)
export const PHD_RE =
  /\b(phd|ph\.d\.|doctoral|doctorate|dissertation|postdoc\w*|post-doc\w*|postdoctoral|early[- ]career (researchers?|scientists?|academics?)|grad(uate)? students?|graduate school|supervis(or|ors|ion)|academic (job market|careers?|jobs?)|(?<!non-)tenure[- ]track|faculty job|leaving academia|precari\w*|fixed-term contracts?|wisszeitvg|stipends?|fellowships?|marie (sk\w+-)?curie|msca|veni|erc starting)\b/i

const FIELD_JOURNALS = new Set([
  'Journal of Marketing', 'Journal of Marketing Research', 'Marketing Science',
  'J. of the Acad. of Marketing Science', 'Journal of Consumer Research',
  'Journal of Consumer Psychology', 'Intl. Journal of Research in Marketing', 'Journal of Retailing',
  'Journal of Service Research', 'Journal of Service Management', 'Journal of Interactive Marketing',
  'Psychology & Marketing', 'Journal of Business Research', 'Marketing Letters',
])

export function isFieldJournal(source: string): boolean {
  return FIELD_JOURNALS.has(source)
}

export function classifyLane(title: string, body: string, source: string, topics: string[]): Lane {
  const text = `${title} ${body}`
  const hasAI = AI_RE.test(text)
  const hasField = FIELD_RE.test(text) || isFieldJournal(source)

  // Field lane: AI meets marketing, consumers or services
  if (hasAI && hasField) return 'field'

  // PhD lane: the title itself must be about early careers (bodies mention "PhD" in author bios)
  if (PHD_RE.test(title) || (topics.includes('PhD & PostDoc Life') && PHD_RE.test(body))) return 'phd'
  if (topics.includes('Academic Careers') && PHD_RE.test(text)) return 'phd'

  return 'other'
}

// Score shift per lane. Keeps strong "other" items visible but stops
// Inside Higher Ed news from outranking an AI x consumer paper.
export const LANE_BOOST: Record<Lane, number> = { field: 25, phd: 15, other: -10 }

// Which lane gets drafted on which weekday (0 = Sunday). Two field, one PhD.
export const DRAFT_DAYS: Record<number, Lane> = { 1: 'field', 2: 'phd', 4: 'field' }
