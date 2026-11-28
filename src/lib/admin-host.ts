// Route by pathname only so /admin is independent of Vercel previews,
// custom domains, and Vite's SPA fallback host.
export function isAdminPath(pathname: string) {
  return pathname === '/admin' || pathname === '/admin/';
}
