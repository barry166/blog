import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const tempRoot = resolve('.multilang-workspace')
const tempOutput = resolve(tempRoot, '.multilang-public')

function runHexo(args, options = {}) {
  const result = spawnSync(npx, ['hexo', ...args], { stdio: 'inherit', ...options })
  return result.status ?? 1
}

function generateChinese() {
  // db.json 可能残留早期英文构建的缓存，不清理会让英文页面混进中文站点
  const cleanStatus = runHexo(['clean', '--config', '_config.yml'])
  if (cleanStatus !== 0) process.exit(cleanStatus)

  const status = runHexo(['generate', '--config', '_config.yml'])
  if (status !== 0) process.exit(status)
}

function prepareEnglishWorkspace() {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })

  symlinkSync(resolve('source-en'), resolve(tempRoot, 'source-en'), 'junction')
  symlinkSync(resolve('node_modules'), resolve(tempRoot, 'node_modules'), 'junction')
  symlinkSync(resolve('package.json'), resolve(tempRoot, 'package.json'), 'file')
  symlinkSync(resolve('themes'), resolve(tempRoot, 'themes'), 'junction')
  symlinkSync(resolve('scaffolds'), resolve(tempRoot, 'scaffolds'), 'junction')
  symlinkSync(resolve('scripts'), resolve(tempRoot, 'scripts'), 'junction')
  symlinkSync(resolve('_config.en.yml'), resolve(tempRoot, '_config.yml'), 'file')
  symlinkSync(resolve('_config.butterfly.yml'), resolve(tempRoot, '_config.butterfly.yml'), 'file')
}

function generateEnglish() {
  prepareEnglishWorkspace()

  const status = runHexo(['generate'], { cwd: tempRoot })
  if (status !== 0) {
    rmSync(tempRoot, { recursive: true, force: true })
    process.exit(status)
  }
}

/**
 * 英文站点 root 为 /en/，Hexo 会把文件直接输出到 public_dir 根目录，
 * 因此整个输出目录对应线上的 /en/。
 */
function copyEnglishOutput() {
  if (!existsSync(resolve(tempOutput, 'index.html'))) {
    console.error(`English build output is missing: ${resolve(tempOutput, 'index.html')}`)
    rmSync(tempRoot, { recursive: true, force: true })
    process.exit(1)
  }

  rmSync(resolve('public/en'), { recursive: true, force: true })
  mkdirSync(resolve('public/en'), { recursive: true })
  cpSync(tempOutput, resolve('public/en'), { recursive: true })

  for (const directory of ['css', 'js', 'img', 'video']) {
    const sourceDirectory = resolve('source', directory)
    cpSync(sourceDirectory, resolve('public/en', directory), { recursive: true, force: true })
  }
}

/** 递归列出目录下所有 HTML 文件，返回相对于 directory 的 POSIX 路径 */
function listHtmlFiles(directory, prefix = '') {
  /** @type {string[]} */
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...listHtmlFiles(resolve(directory, entry.name), relativePath))
    } else if (entry.name.endsWith('.html')) {
      files.push(relativePath)
    }
  }
  return files
}

/** 只有首页、About、系列目录和文章是真正的中英文对照页，列表页内容不一致，不标注 hreflang */
function isTranslatedPage(relativePath) {
  return (
    relativePath === 'index.html' ||
    relativePath === 'about/index.html' ||
    relativePath.startsWith('series/') ||
    /^\d{4}\//.test(relativePath)
  )
}

/** 把 public 下的相对路径转换为线上 URL，去掉结尾的 index.html */
function toPageUrl(siteUrl, relativePath) {
  return `${siteUrl}/${relativePath.replace(/index\.html$/, '')}`
}

/**
 * 为中英文都存在的页面注入 hreflang，告诉搜索引擎两者互为译文。
 * 重复执行时会先移除旧标签，保证结果幂等。
 */
function injectHreflang() {
  const siteUrl = readFileSync('_config.yml', 'utf8').match(/^url:\s*(\S+)/m)[1].replace(/\/$/, '')
  const chineseRoot = resolve('public')
  const englishRoot = resolve('public/en')
  let pairCount = 0

  for (const relativePath of listHtmlFiles(englishRoot)) {
    const chineseFile = resolve(chineseRoot, relativePath)
    if (!isTranslatedPage(relativePath) || !existsSync(chineseFile)) continue

    const chineseUrl = toPageUrl(siteUrl, relativePath)
    const englishUrl = toPageUrl(`${siteUrl}/en`, relativePath)
    const links = [
      `<link rel="alternate" hreflang="zh-CN" href="${chineseUrl}">`,
      `<link rel="alternate" hreflang="en" href="${englishUrl}">`,
      `<link rel="alternate" hreflang="x-default" href="${chineseUrl}">`
    ].join('')

    for (const file of [chineseFile, resolve(englishRoot, relativePath)]) {
      const html = readFileSync(file, 'utf8')
        .replace(/<link rel="alternate" hreflang="[^"]*" href="[^"]*">/g, '')
        .replace('</head>', `${links}</head>`)
      writeFileSync(file, html)
    }
    pairCount += 1
  }

  console.log(`INFO  hreflang injected into ${pairCount} zh/en page pairs`)
}

/** sitemap 插件用 config.url 生成英文首页地址，会缺少结尾斜杠，与 canonical 的 /en/ 不一致 */
function normalizeEnglishSitemap() {
  const sitemapFile = resolve('public/en/sitemap.xml')
  if (!existsSync(sitemapFile)) return

  const sitemap = readFileSync(sitemapFile, 'utf8')
  writeFileSync(sitemapFile, sitemap.replace(/<loc>(https?:\/\/[^<]+\/en)<\/loc>/, '<loc>$1/</loc>'))
}

const englishOnly = process.argv.includes('--english-only')

rmSync(tempRoot, { recursive: true, force: true })

if (!englishOnly) generateChinese()

generateEnglish()
copyEnglishOutput()
rmSync(tempRoot, { recursive: true, force: true })
injectHreflang()
normalizeEnglishSitemap()
