import type { CollectionConfig, FilterOptions } from 'payload';
import { cityOptions, isCityId } from '@/config/map.config';
import {
  accessAssignedCity,
  canChangeCity,
  createInAssignedCity,
} from '@/payload/access/city-scoped';
import { routeNetwork } from '@/payload/endpoints/route-network';
import { resolveRouteSource } from '@/payload/hooks/resolveRouteSource';
import { parseTrailGeometry } from '@/payload/osm/geometry';
import { parseRoutePlan } from '@/payload/routing/plan';
import { parseGeographicBounds } from '@/utils/geographic-bounds';

const publishedTrailsForRouteCity: FilterOptions = ({ data }) =>
  isCityId(data.city)
    ? {
        and: [
          {
            city: { equals: data.city },
            _status: { equals: 'published' },
          },
        ],
      }
    : true;

/** Curated road, greenway, and trail routes shown in Casual mode. */
export const Routes: CollectionConfig = {
  slug: 'routes',
  indexes: [{ fields: ['city', 'routeId'], unique: true }],
  admin: {
    useAsTitle: 'name',
    defaultColumns: [
      'name',
      'city',
      'kind',
      'featured',
      'geometrySource',
      'updatedAt',
    ],
    description:
      'Published routes appear on the map. Feature a route to list it in the home menu. Draw a route, build one from trails and roads, or reuse an import, an existing Trail, or a Mapbox Studio layer.',
    group: 'Map content',
    listSearchableFields: ['name', 'routeId'],
  },
  access: {
    create: createInAssignedCity,
    delete: accessAssignedCity,
    read: ({ req }) =>
      req.user
        ? accessAssignedCity({ req })
        : { _status: { equals: 'published' } },
    update: accessAssignedCity,
  },
  versions: {
    drafts: true,
    maxPerDoc: 50,
  },
  hooks: {
    beforeValidate: [resolveRouteSource],
  },
  endpoints: [
    {
      handler: routeNetwork,
      method: 'get',
      path: '/network',
    },
  ],
  fields: [
    {
      type: 'row',
      fields: [
        {
          name: 'name',
          type: 'text',
          admin: {
            width: '50%',
            description:
              'Leave blank on a new trail-backed route to use the trail name.',
          },
        },
        {
          name: 'city',
          type: 'select',
          required: true,
          options: cityOptions,
          access: {
            update: canChangeCity,
          },
          admin: { width: '25%' },
        },
        {
          name: 'routeId',
          type: 'text',
          index: true,
          admin: {
            width: '25%',
            description:
              'Stable public identifier used by map selection and exports. Leave blank on a new trail-backed route to use the trail slug.',
          },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'kind',
          type: 'select',
          required: true,
          defaultValue: 'ride',
          options: [
            { label: 'Ride', value: 'ride' },
            { label: 'Greenway', value: 'greenway' },
            { label: 'Path', value: 'path' },
            { label: 'Trail', value: 'trail' },
          ],
          admin: {
            width: '25%',
            condition: (_, siblingData) =>
              siblingData.geometrySource !== 'trail',
          },
        },
        {
          name: 'geometrySource',
          type: 'select',
          required: true,
          // New routes are built on the map; the other sources are for
          // routes migrated from elsewhere. A function so the default lives
          // in the app rather than the column: Postgres cannot use an enum
          // value as a default in the transaction that adds it.
          defaultValue: () => 'composed',
          options: [
            { label: 'Start new', value: 'drawn' },
            { label: 'Built on the map', value: 'composed' },
            { label: 'Imported geometry', value: 'imported' },
            { label: 'Existing trail', value: 'trail' },
            { label: 'Mapbox Studio layer', value: 'studio' },
          ],
          admin: {
            width: '25%',
            description:
              'Start new to draw a line, build a route with trail and road snapping, or reuse existing geometry.',
          },
        },
        {
          name: 'sourceTrail',
          type: 'relationship',
          relationTo: 'trails',
          filterOptions: publishedTrailsForRouteCity,
          admin: {
            width: '50%',
            condition: (_, siblingData) =>
              siblingData.geometrySource === 'trail',
            description:
              'Select a curated trail to expose it in the Casual routes tab.',
          },
        },
      ],
    },
    {
      name: 'description',
      type: 'textarea',
      admin: {
        description: 'Short description shown under the route in Casual mode.',
      },
    },
    {
      name: 'featured',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: 'Show this route in the home map’s Casual menu.',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'color',
          type: 'text',
          required: true,
          defaultValue: '#2563EB',
          admin: { width: '25%' },
        },
        {
          name: 'defaultWidth',
          type: 'number',
          required: true,
          defaultValue: 8,
          min: 1,
          admin: { width: '25%' },
        },
        {
          name: 'opacity',
          type: 'number',
          required: true,
          defaultValue: 1,
          min: 0,
          max: 1,
          admin: { width: '25%' },
        },
        {
          name: 'distance',
          type: 'number',
          min: 0,
          admin: {
            width: '25%',
            // A built route's distance is measured from its line on save and
            // shown by the editor, so there is nothing here to type.
            condition: (_, siblingData) =>
              siblingData.geometrySource !== 'trail' &&
              siblingData.geometrySource !== 'composed' &&
              siblingData.geometrySource !== 'drawn',
            description: 'Route distance in miles.',
          },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'isDirectional',
          label: 'Directional',
          type: 'checkbox',
          defaultValue: false,
          admin: {
            width: '25%',
            description: 'Show arrows when the route is selected on the map.',
          },
        },
        {
          name: 'reverseDirection',
          type: 'checkbox',
          defaultValue: false,
          admin: {
            width: '25%',
            // Flips the arrows, so it means nothing without them.
            condition: (_, siblingData) => siblingData.isDirectional === true,
          },
        },
      ],
    },
    {
      name: 'reverseArrowBounds',
      type: 'json',
      admin: {
        // Only arrows read from a Studio layer's tiles are flipped by box; an
        // inline route's arrows follow its own line. Both conditions must hold
        // for the field to do anything.
        condition: (_, siblingData) =>
          siblingData.isDirectional === true &&
          siblingData.geometrySource === 'studio',
        description:
          'Boxes where the arrows point the other way, one [west, south, east, north] per line.',
        components: {
          // Payload's JSON editor loads its code from a CDN that the admin's
          // Content-Security-Policy blocks, so it never finishes loading.
          Field: '@/payload/components/BoundsListField#BoundsListField',
        },
      },
      validate: validateReverseArrowBounds,
    },
    {
      name: 'bounds',
      type: 'json',
      admin: {
        // Measured from the line on save and read only by the public map's
        // zoom-to-fit. There is nothing here for a curator to edit, and the
        // JSON editor it would render cannot load under the admin's CSP.
        hidden: true,
        readOnly: true,
      },
    },
    {
      name: 'plan',
      type: 'json',
      label: 'Route',
      admin: {
        condition: (_, siblingData) =>
          siblingData.geometrySource === 'composed',
        components: {
          Field: '@/payload/components/RouteMapEditor#RouteMapEditor',
        },
      },
      validate: validateRoutePlan,
    },
    {
      name: 'geom',
      type: 'json',
      admin: {
        condition: (_, siblingData) =>
          siblingData.geometrySource === 'imported' ||
          siblingData.geometrySource === 'drawn',
        description:
          'Draw a line, import a GPX file, or adjust its points. Save to measure distance and bounds.',
        components: {
          Field: '@/payload/components/RouteLineEditor#RouteLineEditor',
        },
      },
      validate: validateRouteGeometry,
    },
    {
      type: 'collapsible',
      label: 'Import provenance',
      admin: {
        initCollapsed: true,
        condition: (_, siblingData) =>
          siblingData.geometrySource === 'imported',
      },
      fields: [
        {
          name: 'sourcePath',
          type: 'text',
          admin: { readOnly: true },
        },
        {
          name: 'sourceSha256',
          type: 'text',
          admin: { readOnly: true },
        },
        {
          name: 'sourceFeatureCount',
          type: 'number',
          min: 1,
          admin: { readOnly: true },
        },
      ],
    },
  ],
};

export function validateRoutePlan(
  value: unknown,
  options: { siblingData?: Record<string, unknown> } = {},
): string | true {
  if (options.siblingData?.geometrySource !== 'composed') {
    return true;
  }
  const parsed = parseRoutePlan(value);
  return parsed.ok ? true : parsed.error;
}

export function validateRouteGeometry(
  value: unknown,
  options: { siblingData?: Record<string, unknown> } = {},
): string | true {
  const source = options.siblingData?.geometrySource ?? 'imported';
  if (source !== 'imported' && source !== 'drawn') {
    return true;
  }
  const parsed = parseTrailGeometry(value);
  if (!parsed.ok) {
    return parsed.error;
  }
  if (source === 'drawn' && options.siblingData?._status === 'draft')
    return true;
  return parsed.parts.length > 0
    ? true
    : 'Route geometry must contain at least one line.';
}

/** Optional: empty means no box flips any arrows. */
export function validateReverseArrowBounds(value: unknown): string | true {
  if (value === null || value === undefined) return true;
  if (!Array.isArray(value)) {
    return 'Reverse arrow bounds must be a list of [west, south, east, north] boxes.';
  }
  const invalid = value.findIndex(
    (box) => parseGeographicBounds(box) === undefined,
  );
  return invalid === -1
    ? true
    : `Box ${invalid + 1} must be [west, south, east, north] in degrees, with west ≤ east and south ≤ north.`;
}
