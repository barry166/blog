(() => {
  const fixedSubtitles = [
    { zh: "欢迎来到 Barry's Blog", en: "Welcome to Barry's Blog" },
    { zh: '记录技术与生活', en: 'Notes on tech and life' }
  ]

  const quotes = [
    {
      id: 'first-step',
      zh: { text: '千里之行，始于足下。', source: '《道德经》第六十四章' },
      en: { text: 'A journey of a thousand miles begins with a single step.', source: 'Tao Te Ching, chapter 64' }
    },
    {
      id: 'sharpen-tools',
      zh: { text: '工欲善其事，必先利其器。', source: '《论语·卫灵公》' },
      en: { text: 'To do good work, a craftsperson must first sharpen their tools.', source: 'The Analects, Duke Ling of Wei' }
    },
    {
      id: 'learning-practice',
      zh: { text: '学而时习之，不亦说乎？', source: '《论语·学而》' },
      en: { text: 'Is it not a joy to learn and practice what you have learned?', source: 'The Analects, Learning' }
    },
    {
      id: 'small-steps',
      zh: { text: '不积跬步，无以至千里。', source: '《荀子·劝学》' },
      en: { text: 'Only by taking many small steps can you travel a thousand miles.', source: 'Xunzi, Encouraging Learning' }
    }
  ]

  function selectQuote() {
    const key = 'blog.homeQuoteId'
    try {
      const savedId = sessionStorage.getItem(key)
      const savedQuote = quotes.find(quote => quote.id === savedId)
      if (savedQuote) return savedQuote

      const quote = quotes[Math.floor(Math.random() * quotes.length)]
      sessionStorage.setItem(key, quote.id)
      return quote
    } catch {
      return quotes[0]
    }
  }

  let mountedSubtitle

  function mountHomeSubtitle() {
    const subtitle = document.getElementById('subtitle')
    if (!subtitle || subtitle === mountedSubtitle) return

    mountedSubtitle = subtitle
    const language = document.documentElement.lang.startsWith('en') ? 'en' : 'zh'
    const quote = selectQuote()[language]
    const attribution = language === 'en' ? `From ${quote.source}` : `出自${quote.source}`
    const subtitles = fixedSubtitles.map(line => line[language])
    subtitle.textContent = subtitles[0]

    // Butterfly registers cleanup before Typed.js has finished loading.
    window.btf.addGlobalFn('pjaxSendOnce', () => {
      mountedSubtitle = undefined
      window.typed?.destroy()
      window.typed = undefined
    }, 'typedDestroy')

    window.typedJSFn.run(() => {
      if (mountedSubtitle !== subtitle || !subtitle.isConnected) return
      subtitle.textContent = ''
      window.typedJSFn.init([quote.text, attribution, ...subtitles])
    })
  }

  mountHomeSubtitle()
  document.addEventListener('pjax:complete', mountHomeSubtitle)
})()
