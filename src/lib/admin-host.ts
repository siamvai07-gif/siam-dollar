const PRIMARY_HOST = 'siam-dollar.vercel.app';
const ADMIN_HOST = 'admin.siam-dollar.vercel.app';

export function isAdminHostLocation(hostname: string, pathname: string, isDevelopment: boolean) {
  const normalizedHostname = hostname.toLowerCase().replace(/\.$/, '');
  const isAdminPath = pathname === '/admin' || pathname.startsWith('/admin/');

  return normalizedHostname === ADMIN_HOST
    || (normalizedHostname === PRIMARY_HOST && isAdminPath)
    || (isDevelopment && isAdminPath);
}
