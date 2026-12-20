import { Control } from '../control';
export default async function Page({ searchParams }: { searchParams: Promise<{ strava?: string }> }) {
  return <Control view="runner" strava={(await searchParams).strava} />;
}
