import { next } from '@vercel/functions'

const languageCookie = 'blog_language'
const homepageHeaders = {
  'Cache-Control': 'private, no-store',
  Vary: 'Accept-Language, Cookie'
}

function browserLanguage(acceptLanguage) {
  let preferred = 'zh'
  let highestQuality = 0

  for (const range of acceptLanguage.split(',')) {
    const [tag, weight] = range.trim().toLowerCase().split(/\s*;\s*/)
    if (!/^(en|zh)(-[a-z0-9]+)*$/.test(tag)) continue

    const quality = weight === undefined
      ? 1
      : Number(weight.match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?|\.\d{1,3})$/)?.[1])

    if (quality > highestQuality) {
      preferred = tag.split('-')[0]
      highestQuality = quality
    }
  }

  return preferred
}

export default function proxy(request) {
  const url = new URL(request.url)
  const isHome = url.pathname === '/'
  const isEnglishHome = url.pathname === '/en/' || url.pathname === '/en'

  if ((!isHome && !isEnglishHome) || !['GET', 'HEAD'].includes(request.method)) {
    return next()
  }

  const purpose = [request.headers.get('sec-purpose'), request.headers.get('purpose')].join(' ')
  if (/\b(prefetch|prerender)\b/i.test(purpose)) {
    return next({ headers: homepageHeaders })
  }

  const selection = url.searchParams.get('lang')
  if ((isHome && selection === 'zh') || (isEnglishHome && selection === 'en')) {
    const secure = url.protocol === 'https:' ? '; Secure' : ''
    return next({
      headers: {
        ...homepageHeaders,
        'Set-Cookie': `${languageCookie}=${selection}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure}`
      }
    })
  }

  if (!isHome) return next()

  const saved = request.headers.get('cookie')?.match(/(?:^|;\s*)blog_language=(en|zh)(?:;|$)/)?.[1]
  const language = saved ?? browserLanguage(request.headers.get('accept-language') ?? '')
  if (language === 'zh') return next({ headers: homepageHeaders })

  return new Response(null, {
    status: 307,
    headers: { ...homepageHeaders, Location: `/en/${url.search}` }
  })
}
