export interface Article {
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
  /** field = AI x marketing/CB/service, phd = PhD & postdoc, other. Missing on items scraped before Dec 2026. */
  lane?: 'field' | 'phd' | 'other'
}

export interface ArticleState {
  seen: boolean
  used: boolean
  savedPost?: string
}
