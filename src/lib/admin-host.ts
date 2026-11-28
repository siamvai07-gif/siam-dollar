const ADMIN_HOST = 'admin.siam-dollar.vercel.app';

export function isAdminHostLocation(hostname: string, pathname: string, isDevelopment: boolean) {
  const normalizedHostname = hostname.toLowerCase().replace(/\.$/, '');
  const isAdminPath = pathname === '/admin' || pathname.startsWith('/admin/');
  return normalizedHostname === ADMIN_HOST || (isDevelopment && isAdminPath);
}
