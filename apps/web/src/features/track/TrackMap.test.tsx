import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TrackedTrip } from './trackModel';

/**
 * P2D-ST6-T05 แผนที่ (MapLibre ถูก mock): หมุดเฉพาะคันที่มีพิกัด/จุดที่กดสถานะ · เส้นทางแผน · กล่องรถ 3 มิติ ·
 * คลิกหมุด = เลือกเที่ยว · โหลด style ไม่ได้ = load-failed · ไม่มี WebGL = no-gl
 */
const fake = vi.hoisted(() => {
  const maps: FakeMap[] = [];
  const markers: { el: HTMLElement; lngLat: [number, number]; removed: boolean }[] = [];
  class FakeMap {
    handlers: Record<string, ((e?: unknown) => void)[]> = {};
    sources: Record<string, { data: unknown; setData(d: unknown): void }> = {};
    layers: Record<string, { layout: Record<string, unknown> }> = { 'building-3d': { layout: {} } };
    calls: string[] = [];
    constructor(public opts: Record<string, unknown>) {
      maps.push(this);
    }
    on(ev: string, fn: (e?: unknown) => void) {
      (this.handlers[ev] ??= []).push(fn);
      return this;
    }
    off() {
      return this;
    }
    fire(ev: string, e?: unknown) {
      for (const fn of this.handlers[ev] ?? []) fn(e);
    }
    addSource(id: string) {
      const s = {
        data: null as unknown,
        setData(d: unknown) {
          s.data = d;
        },
      };
      this.sources[id] = s;
    }
    addLayer(l: { id: string }) {
      this.layers[l.id] = { layout: {} };
    }
    getSource(id: string) {
      return this.sources[id];
    }
    getLayer(id: string) {
      return this.layers[id];
    }
    setLayoutProperty(id: string, k: string, v: unknown) {
      this.layers[id]!.layout[k] = v;
    }
    getZoom() {
      return 9;
    }
    getCenter() {
      return { lat: 13.5, lng: 100.8 };
    }
    getBearing() {
      return 0;
    }
    dragRotate = { enable() {}, disable() {} };
    touchZoomRotate = { enableRotation() {}, disableRotation() {} };
    jumpTo() {
      this.calls.push('jumpTo');
    }
    easeTo() {
      this.calls.push('easeTo');
    }
    flyTo() {
      this.calls.push('flyTo');
    }
    fitBounds() {
      this.calls.push('fitBounds');
    }
    zoomIn() {}
    zoomOut() {}
    remove() {}
  }
  class FakeMarker {
    m: { el: HTMLElement; lngLat: [number, number]; removed: boolean };
    constructor(o: { element: HTMLElement }) {
      this.m = { el: o.element, lngLat: [0, 0], removed: false };
      markers.push(this.m);
    }
    setLngLat(ll: [number, number]) {
      this.m.lngLat = ll;
      return this;
    }
    setOffset() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {
      this.m.removed = true;
    }
  }
  return { maps, markers, FakeMap, FakeMarker, gl: true, fail: false };
});
vi.mock('./mapLib', () => ({
  MAP_STYLE_URL: 'https://tiles.example/style.json',
  glSupport: () => ({ gl: fake.gl, gl2: fake.gl }),
  prefersReducedMotion: () => true,
  loadMapLib: () =>
    fake.fail
      ? Promise.reject(new Error('offline'))
      : Promise.resolve({ Map: fake.FakeMap, Marker: fake.FakeMarker, Popup: class {} }),
}));
const { TrackMap } = await import('./TrackMap');

const base = (o: Partial<TrackedTrip> & { tripId: string }): TrackedTrip =>
  ({
    tripNo: 'TRP-1',
    tripDate: '2026-12-05',
    tripStatus: 'IN_PROGRESS',
    trackingState: 'RUNNING',
    flags: [],
    vehicle: {
      id: 'veh_1',
      plate: '70-1',
      typeName: '6W',
      ownership: 'OWN',
      vehicleClass: '6W',
      capacityKg: null,
    },
    carrierName: null,
    driver: { id: null, name: 'A', phone: null },
    customers: [],
    weightKg: null,
    stops: [
      {
        id: 'stp_1',
        sequence: 1,
        type: 'PICKUP',
        name: 'P',
        status: 'PENDING',
        lat: 13.6,
        lng: 100.6,
        windowEnd: null,
        plannedArrival: null,
        arrivedAt: null,
        departedAt: null,
      },
      {
        id: 'stp_2',
        sequence: 2,
        type: 'DELIVERY',
        name: 'D',
        status: 'PENDING',
        lat: 13.3,
        lng: 101,
        windowEnd: null,
        plannedArrival: null,
        arrivedAt: null,
        departedAt: null,
      },
    ],
    nextStopId: 'stp_1',
    etaAt: null,
    lateMinutes: null,
    stoppedMinutes: null,
    offRouteKm: null,
    remainingKm: null,
    completedAt: null,
    position: {
      lat: 13.5,
      lng: 100.8,
      speedKmh: 40,
      heading: 90,
      accuracyM: 5,
      occurredAt: '2026-12-05T02:59:00Z',
      receivedAt: '2026-12-05T02:59:05Z',
      source: 'driver_app',
    },
    lastEventType: null,
    lastEventAt: null,
    plannedRoute: null,
    ...o,
  }) as TrackedTrip;

const props = (over: Record<string, unknown> = {}) => ({
  mode: '3d' as const,
  trips: [base({ tripId: 'trp_a' }), base({ tripId: 'trp_b', position: null })],
  selectedId: null,
  follow: false,
  trail: null,
  replay: null,
  now: Date.parse('2026-12-05T03:00:00Z'),
  t: (k: string) => k,
  onSelect: vi.fn(),
  onOpenTrip: vi.fn(),
  onFollowOff: vi.fn(),
  onBearing: vi.fn(),
  onStatus: vi.fn(),
  ...over,
});

describe('TrackMap', () => {
  it('โหลดแล้ว: ready · หมุดเฉพาะคันที่มีจุด · เส้นทางแผน · กล่องรถ 3 มิติ · คลิกหมุด = เลือก', async () => {
    const p = props();
    render(<TrackMap {...p} />);
    await act(async () => {});
    const map = fake.maps.at(-1)!;
    expect(map.opts.style).toBe('https://tiles.example/style.json');
    expect(map.opts.pitch).toBe(55);
    await act(async () => map.fire('load'));
    expect(p.onStatus).toHaveBeenLastCalledWith('ready');
    const live = fake.markers.filter((m) => !m.removed && m.el.style.pointerEvents !== 'none');
    // ป้ายชื่อสถานที่ของจุดแวะ (ไม่ซ้ำ) — ไม่รับคลิก
    const sites = fake.markers.filter((m) => !m.removed && m.el.style.pointerEvents === 'none');
    expect(sites).toHaveLength(2);
    // trp_b ไม่มีพิกัดและยังไม่กดสถานะจุดใด → ไม่วาด
    expect(live).toHaveLength(1);
    expect(live[0]!.lngLat).toEqual([100.8, 13.5]);
    const plan = map.sources['trk-plan']!.data as { features: unknown[] };
    expect(plan.features).toHaveLength(2);
    const fx = map.sources['trk-fx']!.data as { features: unknown[] };
    expect(fx.features).toHaveLength(2); // ตัวรถ + หัวเก๋ง ของคันที่มีพิกัด
    expect(map.layers['building-3d']!.layout.visibility).toBe('visible');
    act(() => live[0]!.el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(p.onSelect).toHaveBeenCalledWith('trp_a', true);
  });

  it('2 มิติ: ซ่อนอาคาร/กล่องรถ', async () => {
    render(<TrackMap {...props({ mode: '2d' })} />);
    await act(async () => {});
    const map = fake.maps.at(-1)!;
    await act(async () => map.fire('load'));
    expect(map.opts.pitch).toBe(0);
    expect(map.layers['building-3d']!.layout.visibility).toBe('none');
    expect(map.layers['trk-fx']!.layout.visibility).toBe('none');
  });

  it('โหลดไลบรารีไม่ได้ = load-failed · ไม่มี WebGL = no-gl', async () => {
    fake.fail = true;
    const p = props();
    render(<TrackMap {...p} />);
    await act(async () => {});
    expect(p.onStatus).toHaveBeenLastCalledWith('load-failed');
    fake.fail = false;
    fake.gl = false;
    const q = props();
    render(<TrackMap {...q} />);
    expect(q.onStatus).toHaveBeenLastCalledWith('no-gl');
    fake.gl = true;
  });
});
