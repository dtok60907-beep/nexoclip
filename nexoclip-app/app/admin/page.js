import { requireAdminPage } from '../../src/lib/auth/adminPageAccess.js';
import AdminOverviewDashboard from '../../components/AdminOverviewDashboard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Command Center | NexoClip Admin', robots: { index: false, follow: false } };

export default async function AdminOverviewPage() {
  await requireAdminPage();
  return <AdminOverviewDashboard />;
}
