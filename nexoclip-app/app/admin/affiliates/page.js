import { requireAdminPage } from '../../../src/lib/auth/adminPageAccess.js';
import AdminAffiliatesDashboard from '../../../components/AdminAffiliatesDashboard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Affiliates & Payouts | NexoClip Admin', robots: { index: false, follow: false } };

export default async function AdminAffiliatesPage() {
  await requireAdminPage();
  return <AdminAffiliatesDashboard />;
}
