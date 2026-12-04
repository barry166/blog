/* 自定义脚本 */

(() => {
  const bannerVideoSrc = '/video/banner-smoke-cover.mp4'

  function mountHomeBannerVideo() {
    const header = document.getElementById('page-header')

    if (!header || !header.classList.contains('full_page')) return
    if (header.querySelector('.home-banner-video')) return

    const video = document.createElement('video')
    video.className = 'home-banner-video'
    video.src = bannerVideoSrc
    video.autoplay = true
    video.loop = false
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.setAttribute('aria-hidden', 'true')
    video.setAttribute('muted', '')
    video.setAttribute('playsinline', '')
    video.addEventListener('ended', () => {
      video.pause()
    }, { once: true })

    header.prepend(video)

    const play = video.play()
    if (play && typeof play.catch === 'function') {
      play.catch(() => {
        video.remove()
      })
    }
  }

  function mountHomeAuthorEmail() {
    const icons = document.querySelector('#page-header.full_page + #content-inner .card-info-social-icons')
    if (!icons || icons.querySelector('a[href^="mailto:"]')) return

    const label = document.documentElement.lang.startsWith('en') ? 'Email me' : '发邮件'
    const link = document.createElement('a')
    link.className = 'social-icon'
    link.href = 'mailto:solkatt.one@gmail.com'
    link.title = label
    link.setAttribute('aria-label', label)

    const icon = document.createElement('i')
    icon.className = 'fas fa-envelope'
    icon.setAttribute('aria-hidden', 'true')
    link.append(icon)
    icons.append(link)
  }

  function mountHomeFeatures() {
    mountHomeBannerVideo()
    mountHomeAuthorEmail()
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountHomeFeatures)
  } else {
    mountHomeFeatures()
  }

  document.addEventListener('pjax:complete', mountHomeFeatures)
})()
