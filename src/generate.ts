import type { Article } from './types'
import type { Tone } from './store'
import { buildPostPrompt } from './post-prompt'

const TONE_INSTRUCTIONS: Record<Tone, string> = {
  'Reflective': 'Write in a thoughtful, introspective tone. Share a personal reflection or lesson learned.',
  'Hype Check': 'Separate the claim from the evidence. Say what the finding actually shows, what it does not, and what a sensible person should do with it. Neither cheerleading nor doom.',
  'Hot Take': 'Lead with a bold, contrarian opinion. Be provocative but substantive.',
  'Data-Driven': 'Lead with the key finding or statistic. Be analytical and precise.',
  'Question-Led': 'Open with a thought-provoking question. Build curiosity.',
  'Storytelling': 'Frame this as a short narrative. Use a scene or anecdote to draw the reader in.',
}

export async function generateLinkedInPost(
  article: Article,
  apiKey: string,
  tone: Tone = 'Reflective',
): Promise<string> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-5-5',
      // Sonnet 5.5 thinks by default; leave headroom so thinking can't starve the post
      max_tokens: 16000,
      output_config: { effort: 'low' },
      messages: [
        {
          role: 'user',
          content: buildPostPrompt(article, article.lane ?? 'other', TONE_INSTRUCTIONS[tone]),
        },
      ],
    }),
  })

  if (!response.ok) {
    const error = await response.text()
    throw new Error(`API error (${response.status}): ${error}`)
  }

  const data = await response.json()
  if (data.stop_reason === 'refusal') throw new Error('The model declined to draft this post')
  // Thinking blocks come before the text, so content[0] is not the post
  const text = (data.content ?? [])
    .filter((b: { type: string }) => b.type === 'text')
    .map((b: { text: string }) => b.text)
    .join('')
    .trim()
  if (text) return text
  throw new Error(`Unexpected response format (stop_reason: ${data.stop_reason ?? 'unknown'})`)
}
