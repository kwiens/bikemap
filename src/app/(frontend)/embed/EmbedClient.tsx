'use client';

import type { ReactElement } from 'react';
import dynamic from 'next/dynamic';
import { AWAITS_MAP_PROPS } from '@/components/NativeShellDocument';
import { type CityContent, publishCityContent } from '@/data/city-content';

const EmbedMap = dynamic(() => import('@/components/embed/EmbedMap'), {
  ssr: false,
  loading: () => (
    <div className="fixed inset-0 flex items-center justify-center bg-gray-100">
      Loading map...
    </div>
  ),
});

export default function EmbedClient({
  content,
}: {
  /** Only the content family selected by the embed mode is loaded. */
  content: CityContent;
}): ReactElement {
  const isActiveCity = publishCityContent(content);
  const attractions = isActiveCity ? (content.attractions ?? []) : [];

  return (
    <main
      className="overflow-hidden fixed inset-0 m-0 p-0"
      {...AWAITS_MAP_PROPS}
    >
      <EmbedMap attractions={attractions} />
    </main>
  );
}
