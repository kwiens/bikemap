import {
  appleAppSiteAssociation,
  cityAppLinks,
} from '@/config/native-app-links';
import { siteConfigForHostname } from '@/config/site.config';
import { getRequestHostname } from '@/utils/request-hostname';

// iOS fetches this (through Apple's CDN) to decide whether the city's app may
// open links to this host. It must be JSON at exactly this path, with no
// redirect, which is why the app claims only the host production answers on.
export async function GET(): Promise<Response> {
  const { cityId } = siteConfigForHostname(await getRequestHostname());
  const association = appleAppSiteAssociation(cityAppLinks(cityId));
  if (!association) return new Response('Not found', { status: 404 });
  return Response.json(association, {
    headers: { 'Cache-Control': 'public, max-age=3600' },
  });
}
