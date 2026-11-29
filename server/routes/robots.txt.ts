import { site } from '../../shared/site'

export default defineEventHandler((event) => {
  setResponseHeader(event, 'content-type', 'text/plain; charset=utf-8')
  return [
    'User-agent: *', 'Allow: /',
    'Content-Signal: search=yes, ai-input=yes, ai-train=yes',
    'Content-Usage: train-ai=y', '',
    `Sitemap: ${site.origin}/sitemap.xml`, '',
  ].join('\n')
})
