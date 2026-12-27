'use strict';

/** شاشات المنسقين — زيارات بدون بيع أو طلبات شراء. */
const coordinatorsCatalog = [
  {
    group: 'ops',
    title: 'المنسقين',
    items: [
      { r: 'coordinators', label: 'المنسقين', icon: '🧭', path: '/coordinators/list', kind: 'list' },
      { r: 'coordinator_route', label: 'جولات المنسقين', icon: '🗺️', path: '/coordinators/route', kind: 'list' },
      {
        r: 'coordinator_tour_map',
        label: 'خريطة جولة المنسق',
        icon: '📍',
        path: '/coordinators/tour-map',
        kind: 'list',
      },
      {
        r: 'coordinator_gps_tracker',
        label: 'تتبع مواقع المنسقين',
        icon: '📡',
        path: '/coordinators/gps-tracker',
        kind: 'list',
      },
    ],
  },
  {
    group: 'reports',
    title: 'تقارير المنسقين',
    items: [
      {
        r: 'report_coordinator_tours',
        label: 'تقرير جولات المنسقين',
        icon: '📋',
        path: '/coordinators/reports/tours',
        kind: 'report',
      },
      {
        r: 'report_coordinator_visits',
        label: 'تقرير زيارات المنسقين',
        icon: '📌',
        path: '/coordinators/reports/visits',
        kind: 'report',
      },
    ],
  },
];

function flatCoordinatorsItems() {
  return coordinatorsCatalog.flatMap((g) => g.items.map((it) => ({ ...it, group: g.group })));
}

module.exports = { coordinatorsCatalog, flatCoordinatorsItems };
