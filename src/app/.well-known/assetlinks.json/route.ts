import { assetLinks, cityAppLinks } from '@/config/native-app-links';
import { siteConfigForHostname } from '@/config/site.config';
import { getRequestHostname } from '@/utils/request-hostname';

// Android fetches this when the city's app is installed, to decide whether
// the app may open links to this host without asking the rider.
export async function GET(): Promise<Response> {
  const { cityId } = siteConfigForHostname(await getRequestHostname());
  const links = assetLinks(cityAppLinks(cityId));
  if (!links) return new Response('Not found', { status: 404 });
  return Response.json(links, {
    headers: { 'Cache-Control': 'public, max-age=3600' },
  });
}
