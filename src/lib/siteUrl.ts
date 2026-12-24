/** The public address of the site. Vercel supplies the production domain. */
export const siteUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'
