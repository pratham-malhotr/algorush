import type { MetadataRoute } from 'next'
import { BLOG_POSTS } from '@/lib/data/blogPosts'
import { siteUrl } from '@/lib/siteUrl'

const pages = ['', '/builder', '/markets', '/arbitrage', '/marketplace', '/pricing', '/docs', '/blog', '/about', '/support', '/terms', '/privacy', '/signup']

export default function sitemap(): MetadataRoute.Sitemap {
  return [...pages, ...BLOG_POSTS.map(({ slug }) => `/blog/${slug}`)].map(path => ({ url: siteUrl + path }))
}
