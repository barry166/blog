# Barry's Blog

基于 [Hexo](https://hexo.io/) 和 [Butterfly](https://butterfly.js.org/) 主题搭建的个人技术博客。

## 技术栈

- **框架**: Hexo 7.3.0
- **主题**: Butterfly 5.5.4
- **部署**: Vercel

## 本地开发

```bash
# 安装依赖
npm install

# 启动本地服务 (localhost:4000)
npm run server

# 生成静态文件
npm run build

# 只构建中文站点
npm run build:zh

# 只构建英文站点
npm run build:en

# 清除缓存
npm run clean
```

## 写作

```bash
# 新建文章
npx hexo new post "文章标题"

# 新建草稿
npx hexo new draft "草稿标题"

# 发布草稿
npx hexo publish "草稿标题"
```

## 目录结构

```
├── source/
│   ├── _posts/        # 文章
│   ├── about/         # 关于页面
│   ├── categories/    # 分类页面
│   ├── tags/          # 标签页面
│   ├── css/           # 自定义样式
│   └── js/            # 自定义脚本
├── source-en/         # 英文站点内容
├── scaffolds/         # 文章模板
├── _config.yml        # Hexo 主配置
├── _config.butterfly.yml  # 主题配置
└── vercel.json        # Vercel 部署配置
```

## 部署

推送到 `main` 分支后，Vercel 会执行 `npm run build`，同时生成中文站点和 `/en/` 英文站点，然后自动部署。

英文站点当前提供首页、About、分类、标签、Harness Agent 系列目录，以及该系列全部 30 篇文章，访问地址是 <https://www.solkatt.me/en/>。

`npm run server` 只预览中文站点。需要同时预览中英文时，先执行 `npm run build`，再用任意静态服务器托管 `public/`，例如 `python3 -m http.server 4000 --directory public`。

构建脚本会在中英文都存在的页面（首页、About、系列目录和已翻译文章）注入 `hreflang`，并修正英文 sitemap 的首页地址。新增译文时保持与中文文章相同的 `permalink`，即可自动建立对应关系。

## License

文章内容采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) 协议。
