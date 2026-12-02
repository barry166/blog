hexo.extend.filter.register('before_generate', () => {
  if (hexo.config.language !== 'en') return

  hexo.theme.config.menu = {
    Home: '/ || fas fa-home',
    Archives: '/archives/ || fas fa-archive',
    Tags: '/tags/ || fas fa-tags',
    Categories: '/categories/ || fas fa-folder-open',
    About: '/about/ || fas fa-heart',
    'Language||fas fa-language': {
      '简体中文': 'https://www.solkatt.me/ || fas fa-globe',
      English: 'https://www.solkatt.me/en/ || fas fa-e'
    }
  }
}, 100)
