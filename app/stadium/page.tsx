import { Stadium } from '../stadium-board';
export const metadata = { title: 'Run Hack 2 — Stadium board' };
export default async function Page({ searchParams }: { searchParams: Promise<{ division?: string }> }) {
  return <Stadium only={(await searchParams).division ?? null} />;
}
