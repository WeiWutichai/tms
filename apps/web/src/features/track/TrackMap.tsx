import { Icon } from '@tms/ui';
import type { GeoJSONSource, Map as MlMap, Marker, Popup } from 'maplibre-gl';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { glSupport, loadMapLib, MAP_STYLE_URL, prefersReducedMotion, type MapLib } from './mapLib';
import {
  etaText,
  hhmm,
  markerPoint,
  planLine,
  STATE_BADGE,
  STATE_COLOR,
  TONE,
  type TrackedTrip,
  type Tr,
} from './trackModel';

/**
 * P2D-ST6-T05 แผนที่ของหน้าติดตามรถ (ต้นแบบ `syncMap()` 2 มิติ + `t3Init()/t3Layers()/t3Frame()` 3 มิติ)
 * MapLibre ตัวเดียวทั้งสองโหมด: 2D = มุมบน ไม่หมุน · 3D = เอียง 55° + อาคาร 3 มิติของ style + รถเป็นกล่อง fill-extrusion
 * (ทางเลือกในต้นแบบเมื่อไม่มี three.js) · ข้อมูลจริงเท่านั้น — ไม่มีรถวิ่งจำลอง (spec/04 §1.1 ข้อ 4)
 */
export type MapMode = '2d' | '3d';
export type MapStatus = 'loading' | 'ready' | 'no-gl' | 'load-failed' | 'render-failed';

export interface TrackMapHandle {
  zoomIn(): void;
  zoomOut(): void;
  north(): void;
  fitAll(): void;
  fitTrip(id: string): void;
}

export interface ReplayView {
  point: { lng: number; lat: number; heading: number | null };
  /** เส้นวิ่งจริงถึงเวลาที่ย้อนดู */
  cut: [number, number][];
}

interface Props {
  mode: MapMode;
  trips: TrackedTrip[];
  selectedId: string | null;
  follow: boolean;
  /** เส้นวิ่งจริงของเที่ยวที่เลือก (ตำแหน่งที่เก็บจริง) */
  trail: [number, number][] | null;
  replay: ReplayView | null;
  now: number;
  t: Tr;
  onSelect(id: string, fly: boolean): void;
  onOpenTrip(id: string): void;
  onFollowOff(): void;
  onBearing(deg: number): void;
  onStatus(s: MapStatus): void;
}

const PAD = { top: 90, left: 300, right: 392, bottom: 60 };
/** กรอบเริ่มต้นเมื่อไม่มีรถ (ภาคกลาง/ตะวันออก — กรอบเดียวกับต้นแบบ) */
const DEFAULT_BOUNDS: [[number, number], [number, number]] = [
  [100.45, 12.62],
  [101.35, 14.6],
];
const EMPTY = { type: 'FeatureCollection' as const, features: [] };
const FONT = "'IBM Plex Sans Thai Looped','IBM Plex Sans',sans-serif";

/** ความยาวรถ (ม.) ตามชั้นรถ (ต้นแบบ: 6 ล้อ 7.4 · 10 ล้อ 9.6 · พ่วง 15) */
const LENGTH_M: Record<string, number> = {
  '4W': 5.2,
  '6W': 7.4,
  '10W': 9.6,
  TRAILER: 15,
  SEMI_TRAILER: 15,
};

/** ป้ายทะเบียน + สถานะ (ต้นแบบ t3Lab) */
function Label({ trip, on, t }: { trip: TrackedTrip; on: boolean; t: Tr }) {
  const b = STATE_BADGE[trip.trackingState];
  const tone = TONE[b.tone];
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        height: 26,
        padding: '0 4px 0 8px',
        background: '#FFFFFF',
        border: `1px solid ${on ? '#2257C4' : '#CDD1C8'}`,
        borderRadius: 8,
        boxShadow: `${on ? '0 0 0 2px rgba(34,87,196,.25),' : ''}0 1px 3px rgba(16,24,40,.18)`,
        font: `600 12px ${FONT}`,
        color: '#101418',
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      {trip.vehicle.plate ?? '—'}
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          height: 18,
          padding: '0 6px',
          borderRadius: 5,
          background: tone.bg,
          color: tone.c,
          fontSize: 11,
          fontWeight: 600,
        }}
      >
        {t(b.label)}
      </span>
    </div>
  );
}

/** หมุดรถ 2 มิติ (ต้นแบบ tripIcon: วงกลม 30 px สีตามสถานะ + ไอคอนรถ) */
function Dot({ trip, on }: { trip: TrackedTrip; on: boolean }) {
  return (
    <div
      style={{
        width: 30,
        height: 30,
        borderRadius: '50%',
        background: STATE_COLOR[trip.trackingState],
        border: '2px solid #fff',
        boxShadow: on
          ? '0 0 0 3px rgba(34,87,196,.35),0 1px 4px rgba(16,24,40,.35)'
          : '0 1px 4px rgba(16,24,40,.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: '#fff',
        cursor: 'pointer',
        boxSizing: 'border-box',
      }}
    >
      <Icon n="truck" s={14} />
    </div>
  );
}

/** ป้ายสถานที่ (ต้นแบบ PLC: 2D syncMap / 3D t3Layers) */
function SiteLabel({ name, flat }: { name: string; flat: boolean }) {
  const label = (
    <span
      style={{
        font: `500 12px ${FONT}`,
        color: '#101418',
        background: '#FFFFFF',
        border: '1px solid #D9DCD4',
        borderRadius: 6,
        padding: '1px 6px',
        whiteSpace: 'nowrap',
      }}
    >
      {name}
    </span>
  );
  if (!flat) return label;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
      <span
        style={{
          width: 14,
          height: 14,
          borderRadius: 4,
          background: '#13213F',
          border: '2px solid #fff',
          boxShadow: '0 1px 3px rgba(0,0,0,.3)',
          boxSizing: 'border-box',
        }}
      />
      {label}
    </div>
  );
}

/** popup ของหมุด 2 มิติ (ต้นแบบ popHtml) */
function PopupBody({
  trip,
  now,
  t,
  onOpen,
}: {
  trip: TrackedTrip;
  now: number;
  t: Tr;
  onOpen(): void;
}) {
  const b = STATE_BADGE[trip.trackingState];
  const tone = TONE[b.tone];
  const row = (k: string, v: string, mono = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '2px 0' }}>
      <span style={{ color: '#3B424C', fontSize: 13 }}>{k}</span>
      <span
        style={{
          color: '#101418',
          ...(mono ? { fontVariantNumeric: 'tabular-nums', fontSize: 13 } : {}),
        }}
      >
        {v}
      </span>
    </div>
  );
  const p = trip.position;
  return (
    <div style={{ fontFamily: FONT, fontSize: 14, lineHeight: 1.6, minWidth: 230 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 6,
        }}
      >
        <span
          style={{
            fontVariantNumeric: 'tabular-nums',
            fontSize: 13,
            fontWeight: 600,
            color: '#2257C4',
          }}
        >
          {trip.vehicle.plate ?? '—'}
        </span>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 22,
            padding: '0 8px',
            borderRadius: 6,
            background: tone.bg,
            color: tone.c,
            fontSize: 12,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          <Icon n={b.icon} s={12} />
          {t(b.label)}
        </span>
      </div>
      {row(t('track.pop.driver'), trip.driver.name ?? '—')}
      {row(t('track.pop.trip'), trip.tripNo ?? '—', true)}
      {row(t('track.pop.eta'), etaText(trip, now, t))}
      {row(
        t('track.pop.speed'),
        p?.speedKmh != null ? t('track.pop.speedV', { n: Math.round(p.speedKmh) }) : '—',
      )}
      {row(
        t('track.pop.updated'),
        p
          ? t('track.pop.ago', {
              n: Math.max(0, Math.round((now - Date.parse(p.occurredAt)) / 60_000)),
            })
          : trip.lastEventAt
            ? hhmm(trip.lastEventAt)
            : '—',
      )}
      <button
        type="button"
        onClick={onOpen}
        style={{
          marginTop: 8,
          width: '100%',
          height: 32,
          border: '1px solid #2257C4',
          borderRadius: 999,
          background: '#fff',
          color: '#2257C4',
          font: `500 14px ${FONT}`,
          cursor: 'pointer',
        }}
      >
        {t('track.pop.open')}
      </button>
    </div>
  );
}

/** polygon หนึ่งชิ้นของกล่องรถ (GeoJSON Feature) */
interface TruckFeature {
  type: 'Feature';
  properties: { c: string; h: number; b: number };
  geometry: { type: 'Polygon'; coordinates: number[][][] };
}

/** กล่องรถ 3 มิติ (ต้นแบบ t3Frame ทาง fill-extrusion): ตัวรถ + หัวเก๋ง หมุนตาม heading ขยายตามซูม */
function truckFeatures(map: MlMap, trips: TrackedTrip[], over: Map<string, ReplayView['point']>) {
  const z = map.getZoom();
  const lat0 = map.getCenter().lat;
  const mpp = (40075016.7 * Math.cos((lat0 * Math.PI) / 180)) / (512 * Math.pow(2, z));
  const k = Math.max(1, ((z > 12 ? 52 : 36) * mpp) / 9);
  const F: TruckFeature[] = [];
  for (const trip of trips) {
    const pt = over.get(trip.tripId) ?? markerPoint(trip);
    if (!pt) continue;
    const L = (LENGTH_M[trip.vehicle.vehicleClass ?? ''] ?? 8) * k;
    const W = 2.5 * k;
    const a = ((pt.heading ?? 0) * Math.PI) / 180;
    const mx = 111320 * Math.cos((pt.lat * Math.PI) / 180);
    const my = 110540;
    const rect = (y0: number, y1: number) =>
      (
        [
          [-W / 2, y0],
          [W / 2, y0],
          [W / 2, y1],
          [-W / 2, y1],
          [-W / 2, y0],
        ] as const
      ).map(([x, y]) => [
        pt.lng + (x * Math.cos(a) + y * Math.sin(a)) / mx,
        pt.lat + (-x * Math.sin(a) + y * Math.cos(a)) / my,
      ]);
    F.push(
      {
        type: 'Feature',
        properties: { c: STATE_COLOR[trip.trackingState], h: 3.6 * k, b: 0.9 * k },
        geometry: { type: 'Polygon', coordinates: [rect(-L / 2, L * 0.22)] },
      },
      {
        type: 'Feature',
        properties: { c: '#F4F5F2', h: 3.2 * k, b: 0.7 * k },
        geometry: { type: 'Polygon', coordinates: [rect(L * 0.25, L / 2)] },
      },
    );
  }
  return { type: 'FeatureCollection' as const, features: F };
}

/** วงกลม geofence (ต้นแบบ circ) */
function circle(lng: number, lat: number, km: number): [number, number][] {
  const o: [number, number][] = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    o.push([
      lng + (km / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.cos(a),
      lat + (km / 110.57) * Math.sin(a),
    ]);
  }
  return o;
}

function boundsOf(lines: [number, number][][]): [[number, number], [number, number]] | null {
  let a = [999, 999, -999, -999];
  for (const P of lines)
    for (const [x, y] of P)
      a = [Math.min(a[0]!, x), Math.min(a[1]!, y), Math.max(a[2]!, x), Math.max(a[3]!, y)];
  return a[0]! > 900
    ? null
    : [
        [a[0]!, a[1]!],
        [a[2]!, a[3]!],
      ];
}

interface MarkerSlot {
  marker: Marker;
  root: Root;
  el: HTMLDivElement;
}

export const TrackMap = forwardRef<TrackMapHandle, Props>(function TrackMap(props, ref) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const libRef = useRef<MapLib | null>(null);
  const slots = useRef(new Map<string, MarkerSlot>());
  const sites = useRef(new Map<string, MarkerSlot>());
  const popup = useRef<{ p: Popup; root: Root } | null>(null);
  const [ready, setReady] = useState(false);
  const live = useRef(props);
  live.current = props;
  const rm = useRef(prefersReducedMotion());

  // สร้างแผนที่ครั้งเดียว
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!glSupport().gl) {
      live.current.onStatus('no-gl');
      return;
    }
    let dead = false;
    let map: MlMap | null = null;
    live.current.onStatus('loading');
    const timer = window.setTimeout(() => {
      if (!dead && !mapRef.current) live.current.onStatus('load-failed');
    }, 15_000);
    loadMapLib().then(
      (ml) => {
        if (dead) return;
        libRef.current = ml;
        try {
          const is3 = live.current.mode === '3d';
          map = new ml.Map({
            container: el,
            style: MAP_STYLE_URL,
            bounds: DEFAULT_BOUNDS,
            fitBoundsOptions: { padding: PAD },
            pitch: is3 ? 55 : 0,
            bearing: is3 ? -12 : 0,
            maxPitch: 70,
            pixelRatio: Math.min(2, window.devicePixelRatio || 1),
            attributionControl: { compact: true },
            fadeDuration: 0,
          });
        } catch {
          live.current.onStatus('render-failed');
          return;
        }
        let errN = 0;
        map.on('error', (e) => {
          errN++;
          if (errN === 1) console.warn('[track-map]', e?.error?.message);
          if (!mapRef.current && !dead) live.current.onStatus('load-failed');
        });
        const stop = (e: { originalEvent?: unknown }) => {
          if (e.originalEvent && live.current.follow) live.current.onFollowOff();
        };
        map.on('dragstart', stop);
        map.on('rotatestart', stop);
        map.on('pitchstart', stop);
        map.on('rotate', () => live.current.onBearing(map!.getBearing()));
        map.on('load', () => {
          if (dead || !map) return;
          window.clearTimeout(timer);
          try {
            map.addSource('trk-geo', { type: 'geojson', data: EMPTY });
            map.addSource('trk-plan', { type: 'geojson', data: EMPTY });
            map.addSource('trk-act', { type: 'geojson', data: EMPTY });
            map.addSource('trk-stops', { type: 'geojson', data: EMPTY });
            map.addSource('trk-fx', { type: 'geojson', data: EMPTY });
            map.addLayer({
              id: 'trk-geo-f',
              type: 'fill',
              source: 'trk-geo',
              paint: { 'fill-color': '#2257C4', 'fill-opacity': 0.08 },
            });
            map.addLayer({
              id: 'trk-geo-l',
              type: 'line',
              source: 'trk-geo',
              paint: {
                'line-color': '#2257C4',
                'line-opacity': 0.5,
                'line-width': 1.5,
                'line-dasharray': [3, 2],
              },
            });
            map.addLayer({
              id: 'trk-plan',
              type: 'line',
              source: 'trk-plan',
              layout: { 'line-join': 'round' },
              paint: {
                'line-color': '#59606B',
                'line-width': ['case', ['get', 'sel'], 3.5, 2.5],
                'line-opacity': 0.85,
                'line-dasharray': [2, 2],
              },
            });
            map.addLayer({
              id: 'trk-act-s',
              type: 'line',
              source: 'trk-act',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': '#101418',
                'line-opacity': 0.2,
                'line-width': 9,
                'line-blur': 3,
                'line-translate': [2, 5],
              },
            });
            map.addLayer({
              id: 'trk-act',
              type: 'line',
              source: 'trk-act',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: { 'line-color': '#2257C4', 'line-width': 5 },
            });
            map.addLayer({
              id: 'trk-stops',
              type: 'circle',
              source: 'trk-stops',
              paint: {
                'circle-radius': 7,
                'circle-color': ['get', 'c'],
                'circle-stroke-color': '#FFFFFF',
                'circle-stroke-width': 2,
              },
            });
            map.addLayer({
              id: 'trk-fx',
              type: 'fill-extrusion',
              source: 'trk-fx',
              paint: {
                'fill-extrusion-color': ['get', 'c'],
                'fill-extrusion-height': ['get', 'h'],
                'fill-extrusion-base': ['get', 'b'],
                'fill-extrusion-opacity': 0.95,
              },
            });
            mapRef.current = map;
            setReady(true);
            live.current.onStatus('ready');
          } catch {
            live.current.onStatus('render-failed');
          }
        });
      },
      () => {
        if (!dead) live.current.onStatus('load-failed');
      },
    );
    const markers = slots.current;
    const siteSlots = sites.current;
    return () => {
      dead = true;
      window.clearTimeout(timer);
      for (const s of markers.values()) {
        s.marker.remove();
        const r = s.root;
        queueMicrotask(() => r.unmount());
      }
      markers.clear();
      for (const s of siteSlots.values()) s.marker.remove();
      siteSlots.clear();
      popup.current?.p.remove();
      popup.current = null;
      mapRef.current = null;
      try {
        map?.remove();
      } catch {
        /* แผนที่ถูกทิ้งแล้ว */
      }
    };
  }, []);

  const is3 = props.mode === '3d';

  // โหมด 2D/3D: มุมกล้อง + อาคาร 3 มิติ + กล่องรถ + การหมุน
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const vis = is3 ? 'visible' : 'none';
    if (map.getLayer('building-3d')) map.setLayoutProperty('building-3d', 'visibility', vis);
    if (map.getLayer('trk-fx')) map.setLayoutProperty('trk-fx', 'visibility', vis);
    if (is3) {
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
    } else {
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
    }
    const o = { pitch: is3 ? 55 : 0, bearing: is3 ? -12 : 0 };
    if (rm.current) map.jumpTo(o);
    else map.easeTo({ ...o, duration: 600 });
  }, [is3, ready]);

  // หมุดรถ (DOM marker ต่อเที่ยว)
  const replayPt = props.replay?.point ?? null;
  useEffect(() => {
    const map = mapRef.current;
    const ml = libRef.current;
    if (!map || !ml || !ready) return;
    const keep = new Set<string>();
    for (const trip of props.trips) {
      const sel = trip.tripId === props.selectedId;
      const pt = sel && replayPt ? replayPt : markerPoint(trip);
      if (!pt) continue;
      keep.add(trip.tripId);
      let s = slots.current.get(trip.tripId);
      if (!s) {
        const el = document.createElement('div');
        const id = trip.tripId;
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const cur = live.current;
          const tr = cur.trips.find((x) => x.tripId === id);
          cur.onSelect(id, cur.mode === '3d');
          if (cur.mode === '2d' && tr) openPopup(tr);
        });
        const marker = new ml.Marker({ element: el, anchor: 'center' })
          .setLngLat([pt.lng, pt.lat])
          .addTo(map);
        s = { marker, root: createRoot(el), el };
        slots.current.set(trip.tripId, s);
      }
      s.marker.setLngLat([pt.lng, pt.lat]);
      // 3 มิติ = ป้ายลอยเหนือกล่องรถ · 2 มิติ = วงกลมสีสถานะ
      s.marker.setOffset(is3 ? [0, -20] : [0, 0]);
      s.el.style.zIndex = sel ? '3' : '1';
      s.root.render(
        is3 ? <Label trip={trip} on={sel} t={props.t} /> : <Dot trip={trip} on={sel} />,
      );
    }
    for (const [id, s] of slots.current)
      if (!keep.has(id)) {
        s.marker.remove();
        const r = s.root;
        queueMicrotask(() => r.unmount());
        slots.current.delete(id);
      }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.trips, props.selectedId, replayPt, is3, ready, props.t]);

  // ชื่อสถานที่ของจุดแวะ (ต้นแบบ PLC: 2D = สี่เหลี่ยมกรมท่า + ป้าย · 3D = ป้ายใต้หมุด) — ไม่รับคลิก
  useEffect(() => {
    const map = mapRef.current;
    const ml = libRef.current;
    if (!map || !ml || !ready) return;
    const want = new Map<string, { name: string; lng: number; lat: number }>();
    for (const trip of props.trips)
      for (const s of trip.stops)
        if (s.lat !== null && s.lng !== null && want.size < 300)
          want.set(`${s.lng},${s.lat}`, { name: s.name, lng: s.lng, lat: s.lat });
    for (const [k, v] of want) {
      let s = sites.current.get(k);
      if (!s) {
        const el = document.createElement('div');
        el.style.pointerEvents = 'none';
        const marker = new ml.Marker({ element: el, anchor: 'top-left' })
          .setLngLat([v.lng, v.lat])
          .addTo(map);
        s = { marker, root: createRoot(el), el };
        sites.current.set(k, s);
      }
      s.marker.setOffset(is3 ? [-20, 6] : [-7, -7]);
      s.root.render(<SiteLabel name={v.name} flat={!is3} />);
    }
    for (const [k, s] of sites.current)
      if (!want.has(k)) {
        s.marker.remove();
        const r = s.root;
        queueMicrotask(() => r.unmount());
        sites.current.delete(k);
      }
  }, [props.trips, is3, ready]);

  function openPopup(trip: TrackedTrip) {
    const map = mapRef.current;
    const ml = libRef.current;
    const pt = markerPoint(trip);
    if (!map || !ml || !pt) return;
    popup.current?.p.remove();
    const el = document.createElement('div');
    const root = createRoot(el);
    const cur = live.current;
    root.render(
      <PopupBody
        trip={trip}
        now={cur.now}
        t={cur.t}
        onOpen={() => live.current.onOpenTrip(trip.tripId)}
      />,
    );
    const p = new ml.Popup({ offset: [0, -16], maxWidth: '280px' })
      .setLngLat([pt.lng, pt.lat])
      .setDOMContent(el)
      .addTo(map);
    p.on('close', () => queueMicrotask(() => root.unmount()));
    popup.current = { p, root };
  }

  // เส้นทางแผน (ทุกคันที่แสดง — ต้นแบบ) · จุดแวะ + geofence + เส้นวิ่งจริง (เฉพาะคันที่เลือก)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const src = (id: string) => map.getSource(id) as GeoJSONSource | undefined;
    const sel = props.trips.find((x) => x.tripId === props.selectedId) ?? null;
    src('trk-plan')?.setData({
      type: 'FeatureCollection',
      features: [...props.trips]
        .sort(
          (a, b) => Number(a.tripId === props.selectedId) - Number(b.tripId === props.selectedId),
        )
        .map((x) => ({ line: planLine(x), sel: x.tripId === props.selectedId }))
        .filter((x) => x.line.length >= 2)
        .map((x) => ({
          type: 'Feature',
          properties: { sel: x.sel },
          geometry: { type: 'LineString', coordinates: x.line },
        })),
    });
    const next = sel?.nextStopId ?? null;
    src('trk-stops')?.setData({
      type: 'FeatureCollection',
      features: (sel?.stops ?? [])
        .filter((s) => s.lat !== null && s.lng !== null)
        .map((s) => ({
          type: 'Feature',
          properties: {
            c: ['COMPLETED', 'FAILED', 'SKIPPED'].includes(s.status)
              ? '#17733F'
              : s.id === next
                ? '#2257C4'
                : '#9BA1A8',
          },
          geometry: { type: 'Point', coordinates: [s.lng!, s.lat!] },
        })),
    });
    src('trk-geo')?.setData({
      type: 'FeatureCollection',
      features: (sel?.stops ?? [])
        .filter((s) => s.type === 'DELIVERY' && s.lat !== null && s.lng !== null)
        .map((s) => ({
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [circle(s.lng!, s.lat!, 0.3)] },
        })),
    });
    const act = props.replay?.cut ?? props.trail;
    src('trk-act')?.setData({
      type: 'FeatureCollection',
      features:
        act && act.length >= 2
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: act },
              },
            ]
          : [],
    });
  }, [props.trips, props.selectedId, props.trail, props.replay, ready]);

  // กล่องรถ 3 มิติ — คำนวณใหม่เมื่อข้อมูล/ซูมเปลี่ยน
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !is3) return;
    const over = new Map<string, ReplayView['point']>();
    if (props.selectedId && replayPt) over.set(props.selectedId, replayPt);
    const draw = () =>
      (map.getSource('trk-fx') as GeoJSONSource | undefined)?.setData(
        truckFeatures(map, props.trips, over),
      );
    draw();
    map.on('zoomend', draw);
    return () => {
      map.off('zoomend', draw);
    };
  }, [props.trips, props.selectedId, replayPt, is3, ready]);

  // ติดตามคันนี้: กล้องตามตำแหน่งล่าสุด (3 มิติหมุนตาม heading)
  const selTrip = props.trips.find((x) => x.tripId === props.selectedId) ?? null;
  const followPt = props.follow && selTrip ? markerPoint(selTrip) : null;
  const followKey = followPt ? `${followPt.lng},${followPt.lat},${followPt.heading}` : '';
  const followed = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (!followPt) {
      followed.current = false;
      return;
    }
    const o = {
      center: [followPt.lng, followPt.lat] as [number, number],
      ...(is3 ? { bearing: followPt.heading ?? map.getBearing() } : {}),
    };
    if (!followed.current) {
      followed.current = true;
      const first = { ...o, zoom: 15.2, ...(is3 ? { pitch: 64 } : {}) };
      if (rm.current) map.jumpTo(first);
      else map.flyTo({ ...first, duration: 1100 });
    } else if (rm.current) map.jumpTo(o);
    else map.easeTo({ ...o, duration: 800 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followKey, ready, is3]);

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => mapRef.current?.zoomIn(),
      zoomOut: () => mapRef.current?.zoomOut(),
      north: () => {
        const map = mapRef.current;
        if (!map) return;
        live.current.onFollowOff();
        const o = { bearing: 0, pitch: live.current.mode === '3d' ? 55 : 0 };
        if (rm.current) map.jumpTo(o);
        else map.easeTo({ ...o, duration: 600 });
      },
      fitAll: () => {
        const map = mapRef.current;
        if (!map) return;
        live.current.onFollowOff();
        const trips = live.current.trips;
        const pts = trips.flatMap((x) => {
          const p = markerPoint(x);
          return p ? [[p.lng, p.lat] as [number, number]] : [];
        });
        const bb = boundsOf([pts, ...trips.map(planLine)]) ?? DEFAULT_BOUNDS;
        map.fitBounds(bb, {
          padding: PAD,
          maxZoom: 13,
          pitch: live.current.mode === '3d' ? 55 : 0,
          bearing: live.current.mode === '3d' ? -12 : 0,
          duration: rm.current ? 0 : 900,
        });
      },
      fitTrip: (id: string) => {
        const map = mapRef.current;
        const trip = live.current.trips.find((x) => x.tripId === id);
        if (!map || !trip) return;
        live.current.onFollowOff();
        const p = markerPoint(trip);
        const bb = boundsOf([planLine(trip), live.current.trail ?? [], p ? [[p.lng, p.lat]] : []]);
        if (!bb) return;
        map.fitBounds(bb, {
          padding: { ...PAD, bottom: 200 },
          maxZoom: 15,
          pitch: live.current.mode === '3d' ? 50 : 0,
          duration: rm.current ? 0 : 900,
        });
      },
    }),
    [],
  );

  // เลือกคันใหม่ใน 3 มิติ → บินไปที่รถ (ต้นแบบ t3Select)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !selTrip || props.follow) return;
    const p = markerPoint(selTrip);
    if (!p) return;
    const o = {
      center: [p.lng, p.lat] as [number, number],
      zoom: Math.max(map.getZoom(), is3 ? 12.5 : 11),
      ...(is3 ? { pitch: 58 } : {}),
    };
    if (rm.current) map.jumpTo(o);
    else if (is3) map.flyTo({ ...o, duration: 1000 });
    else map.easeTo({ ...o, duration: 500 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selectedId, ready]);

  return (
    <div
      ref={box}
      data-testid="track-map"
      style={{ position: 'absolute', inset: 0, background: '#EBEDE8' }}
    />
  );
});
