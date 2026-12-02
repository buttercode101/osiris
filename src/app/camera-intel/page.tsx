'use client';

import './workspace.css';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity, ArrowDownUp, ArrowRight, Bookmark, Camera, Check, ChevronDown,
  CircleDot, Crosshair, Focus, Layers3, LocateFixed, MapPin, Maximize2,
  Minus, Moon, Pentagon, RefreshCw, Route, Share2, ShieldAlert, Sun, Trash2, X,
} from 'lucide-react';
import { camerasInArea, imageFreshness, isSimpleRing, nearestCameras, routeCoverage, type SpatialCamera } from '@/lib/camera-spatial';
import { formatArea, formatDistance, haversine } from '@/lib/geo';
import { loadCameraCatalog, mergeCameraCatalog, type CatalogCamera } from '@/lib/camera-catalog';
import { toShape, queryRing, type DrawMode, type DrawProgress, type DrawResult, type DrawnShape } from '@/lib/draw';
import type { CameraCardProps } from '@/components/CameraViewer';
import { previewMedia } from '@/lib/camera-preview';
import { parseMapLocation } from '@/lib/camera-location';
import { MAX_SAVED_AREAS, MAX_SAVED_ROUTES, canAddSavedArea, canAddSavedRoute } from '@/lib/camera-workspace-store';

const OsirisMap = dynamic(() => import('@/components/OsirisMap'), { ssr: false });
const CameraWall = dynamic(() => import('@/components/CameraWall'), { ssr: false });
const DirectionsBar = dynamic(() => import('@/components/DirectionsBar'), { ssr: false });

type Mode = 'incident' | 'route' | 'area';
type CameraRecord = CameraCardProps['camera'] & SpatialCamera & { distanceKm?: number };
type Pin = { lat: number; lng: number; createdAt: number; cameraIds: string[] };
type SavedRoute = { id: string; name: string; coordinates: [number, number][]; savedAt: number; lastUsedAt?: number };
type SavedArea = { id: string; name: string; shape: DrawnShape; savedAt: number; lastUsedAt?: number };
type Stored = { routes: SavedRoute[]; areas: SavedArea[] };
const INCIDENT_STORE_KEY = 'osiris.camera-incidents.v1';
const RECENT_WINDOW_MS = 120 * 60 * 1000;
const PRESET_CORRIDORS = [
  { id: 'n1-joburg-bloemfontein', label: 'N1 · Johannesburg → Bloemfontein', from: { lat: -26.2041, lng: 28.0473 }, to: { lat: -29.0852, lng: 26.1596 } },
  { id: 'n3-joburg-durban', label: 'N3 · Johannesburg → Durban', from: { lat: -26.2041, lng: 28.0473 }, to: { lat: -29.8587, lng: 31.0218 } },
  { id: 'n2-gqeberha-east-london', label: 'N2 · Gqeberha → East London', from: { lat: -33.9608, lng: 25.6022 }, to: { lat: -33.0153, lng: 27.9116 } },
  { id: 'n4-pretoria-mbombela', label: 'N4 · Pretoria → Mbombela', from: { lat: -25.7479, lng: 28.2293 }, to: { lat: -25.4658, lng: 30.9853 } },
  { id: 'n2-cape-town-george', label: 'N2 · Cape Town → George', from: { lat: -33.9249, lng: 18.4241 }, to: { lat: -33.9630, lng: 22.4617 } },
];
function observationType(camera: CameraRecord) {
  const media = previewMedia(camera);
  if (!media) return 'Type unknown';
  if (media.kind === 'jpg') return 'Snapshot';
  if (media.kind === 'mp4') return 'Video clip';
  return 'Continuous stream';
}
function captureLabel(camera: CameraRecord) {
  return typeof camera.imageTimestamp === 'number' && Number.isFinite(camera.imageTimestamp) ? 'Captured ' + new Date(camera.imageTimestamp).toLocaleString() : 'Capture time unknown';
}
function retrievalLabel(camera: CameraRecord) {
  return typeof camera.imageFetchedAt === 'number' && Number.isFinite(camera.imageFetchedAt) ? 'Retrieved ' + new Date(camera.imageFetchedAt).toLocaleString() : 'Retrieval time unknown';
}
const EMPTY_DATA = {
  cameras: [], commercial_flights: [], private_flights: [], private_jets: [], military_flights: [],
  earthquakes: [], satellites: [], gdelt: [], gdelt_events: [], cf_outages: [], cf_attacks: [],
  malware_threats: [], cyber_attacks: [], cf_attack_origins: [], fires: [], weather_events: [], infrastructure: [],
  maritime_ports: [], maritime_chokepoints: [], maritime_ships: [], balloons: [], radiation: [],
  submarine_cables: [], live_feeds: [], alert_pins: [],
};
const ACTIVE_LAYERS = { cctv: true, cctv_previews: false };
const STORE_KEY = 'osiris.camera-workspace.v1';
const makeId = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : 'item-' + Date.now();
const encode = (value: unknown) => encodeURIComponent(JSON.stringify(value));
function decode<T>(value: string | null): T | null {
  try { return value ? JSON.parse(decodeURIComponent(value)) as T : null; } catch { return null; }
}
function areaRing(shape: DrawnShape): [number, number][] | null {
  const ring = queryRing(shape);
  return ring ? ring as [number, number][] : null;
}
function freshness(camera: CameraRecord) {
  const state = imageFreshness(camera.imageTimestamp);
  if (state === 'unknown') return 'Capture time unknown';
  if (state === 'recent') return 'Captured under 2 min';
  if (state === 'delayed') return 'Captured 2–10 min ago';
  if (state === 'stale') return 'Captured 10–30 min ago';
  return 'Capture older than 30 min';
}
function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="ci-stat"><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>;
}
function CameraRow({ camera, index, distance, onOpen }: { camera: CameraRecord; index: number; distance: string; onOpen: (camera: CameraRecord) => void }) {
  return <button type="button" className="ci-camera-row" onClick={() => onOpen(camera)}>
    <span className="ci-camera-index">{String(index + 1).padStart(2, '0')}</span>
    <span className="ci-camera-main"><strong>{camera.name || 'Unnamed public camera'}</strong><small>{[camera.city, camera.country, camera.source, observationType(camera)].filter(Boolean).join(' · ')}</small><small>{captureLabel(camera)} · {retrievalLabel(camera)}</small></span>
    <span className="ci-camera-meta"><b>{distance}</b><small>{freshness(camera)}</small></span><ArrowRight size={15} />
  </button>;
}

export default function CameraIntelligenceWorkspace() {
  const [mode, setMode] = useState<Mode>('incident');
  const [cameras, setCameras] = useState<CameraRecord[]>([]);
  const [catalogueState, setCatalogueState] = useState<'loading' | 'ready' | 'partial' | 'error'>('loading');
  const [mapReady, setMapReady] = useState(false);
  const [mapCenter, setMapCenter] = useState({ lat: 0, lng: 0 });
  const [flyToLocation, setFlyToLocation] = useState<{ lat: number; lng: number; zoom?: number; ts: number } | null>(null);
  const [incident, setIncident] = useState<Pin | null>(null);
  const [recentIncidents, setRecentIncidents] = useState<Pin[]>([]);
  const [locationInput, setLocationInput] = useState('');
  const [radius, setRadius] = useState(8);
  const [routeCoordinates, setRouteCoordinates] = useState<[number, number][]>([]);
  const [routeDirection, setRouteDirection] = useState<'forward' | 'reverse'>('forward');
  const [routePresetId, setRoutePresetId] = useState(PRESET_CORRIDORS[0].id);
  const [loadingPreset, setLoadingPreset] = useState(false);
  const [showAllRouteCameras, setShowAllRouteCameras] = useState(false);
  const [showDirections, setShowDirections] = useState(false);
  const [areas, setAreas] = useState<DrawnShape[]>([]);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [drawMode, setDrawMode] = useState<DrawMode | null>(null);
  const [drawProgress, setDrawProgress] = useState<DrawProgress | null>(null);
  const [drawCommand, setDrawCommand] = useState<{ action: 'undo' | 'finish' | 'cancel'; seq: number } | null>(null);
  const drawSeq = useRef(0);
  const [cameraWall, setCameraWall] = useState<CameraRecord[]>([]);
  const [saved, setSaved] = useState<Stored>({ routes: [], areas: [] });
  const [saveName, setSaveName] = useState('');
  const [showSaved, setShowSaved] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(true);
  const [notice, setNotice] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mapLayerVisible, setMapLayerVisible] = useState(true);
  const [uiTheme, setUiTheme] = useState<'dark' | 'light'>('dark');
  const [themeLoaded, setThemeLoaded] = useState(false);

  useEffect(() => {
    try {
      const storedTheme = localStorage.getItem('osiris.camera-intel.theme.v1');
      if (storedTheme === 'light' || storedTheme === 'dark') setUiTheme(storedTheme);
    } catch { /* Theme preference is optional. */ }
    setThemeLoaded(true);
  }, []);
  useEffect(() => {
    if (!themeLoaded) return;
    document.body.classList.toggle('theme-light', uiTheme === 'light');
    try { localStorage.setItem('osiris.camera-intel.theme.v1', uiTheme); } catch { /* Keep the current session usable. */ }
    return () => { document.body.classList.remove('theme-light'); };
  }, [uiTheme, themeLoaded]);

  useEffect(() => loadCameraCatalog(batch => {
    setCameras(previous => mergeCameraCatalog(previous as CatalogCamera[], batch) as CameraRecord[]);
    setCatalogueState('ready');
  }, () => setCatalogueState(previous => previous === 'ready' ? 'partial' : 'error')), []);

  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') as Stored;
      setSaved({ routes: Array.isArray(parsed.routes) ? parsed.routes.slice(0, MAX_SAVED_ROUTES) : [], areas: Array.isArray(parsed.areas) ? parsed.areas.slice(0, MAX_SAVED_AREAS) : [] });
      const recent = JSON.parse(localStorage.getItem(INCIDENT_STORE_KEY) || '[]') as Pin[];
      setRecentIncidents(Array.isArray(recent) ? recent.filter(pin => Number.isFinite(pin.createdAt) && Date.now() - pin.createdAt <= RECENT_WINDOW_MS).slice(0, 20) : []);
    } catch { /* Invalid device data is ignored. */ }
  }, []);
  useEffect(() => { try { localStorage.setItem(STORE_KEY, JSON.stringify(saved)); } catch { setNotice('Device storage is full. Remove an older saved item.'); } }, [saved]);
  useEffect(() => { try { localStorage.setItem(INCIDENT_STORE_KEY, JSON.stringify(recentIncidents.filter(pin => Date.now() - pin.createdAt <= RECENT_WINDOW_MS).slice(0, 20))); } catch { /* Recent history is optional. */ } }, [recentIncidents]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedMode = params.get('mode');
    if (sharedMode === 'incident' || sharedMode === 'route' || sharedMode === 'area') setMode(sharedMode);
    if (sharedMode === 'incident') {
      const lat = Number(params.get('lat')), lng = Number(params.get('lng')), at = Number(params.get('at'));
      if (Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180) {
        const restored = { lat, lng, createdAt: Number.isFinite(at) ? at : Date.now(), cameraIds: (params.get('cams') || '').split(',').filter(Boolean) };
        setIncident(restored);
        setRecentIncidents(previous => [restored, ...previous.filter(pin => pin.createdAt !== restored.createdAt || pin.lat !== lat || pin.lng !== lng)].filter(pin => Date.now() - pin.createdAt <= RECENT_WINDOW_MS).slice(0, 20));
        setFlyToLocation({ lat, lng, zoom: 11, ts: Date.now() });
      }
    }
    if (sharedMode === 'route') {
      const path = decode<[number, number][]>(params.get('path'));
      if (path && path.length >= 2) setRouteCoordinates(path);
    }
    if (sharedMode === 'area') {
      const shape = decode<DrawnShape>(params.get('shape'));
      if (shape?.geojson?.geometry?.type === 'Polygon') { setAreas([shape]); setSelectedAreaId(shape.id); }
    }
  }, []);

  const nearestAll = useMemo(() => incident ? nearestCameras(cameras, [incident.lng, incident.lat]) : [], [cameras, incident]);
  const nearest = useMemo(() => nearestAll.filter(item => item.distanceKm <= radius).slice(0, 40), [nearestAll, radius]);
  const incidentOutside = useMemo(() => nearestAll.filter(item => item.distanceKm > radius).slice(0, 4), [nearestAll, radius]);
  const incidentRows = useMemo(() => {
    if (!incident) return [];
    if (!incident.cameraIds.length) return nearest.map(item => ({ ...item.camera, distanceKm: item.distanceKm }));
    const byId = new Map(cameras.map(camera => [String(camera.id), camera]));
    return incident.cameraIds.map(id => byId.get(id)).filter((camera): camera is CameraRecord => !!camera)
      .map(camera => ({ ...camera, distanceKm: haversine([incident.lng, incident.lat], [camera.lng, camera.lat]) }));
  }, [incident, cameras, nearest]);

  const routeResult = useMemo(() => routeCoordinates.length >= 2 ? routeCoverage(routeCoordinates, cameras) : null, [routeCoordinates, cameras]);
  const selectedArea = areas.find(shape => shape.id === selectedAreaId) || areas[0] || null;
  const areaResult = useMemo(() => {
    const ring = selectedArea && areaRing(selectedArea);
    return ring ? camerasInArea(cameras, ring, 5) : { inside: [] as CameraRecord[], nearOutside: [] as { camera: CameraRecord; distanceKm: number }[], nearestOutside: [] as { camera: CameraRecord; distanceKm: number }[] };
  }, [cameras, selectedArea]);
  const routeRows = routeResult?.cameras.map(item => ({ ...item.camera, distanceKm: item.offsetFromRouteKm, distanceAlongRouteKm: item.distanceAlongRouteKm })) || [];
  const areaOutside = areaResult.nearOutside.length ? areaResult.nearOutside : areaResult.nearestOutside;
  const areaRows = [...areaResult.inside, ...areaOutside.map(item => ({ ...item.camera, distanceKm: item.distanceKm }))];
  const visibleRouteRows = showAllRouteCameras ? routeRows : routeRows.slice(0, 40);
  const currentRows = mode === 'incident' ? incidentRows : mode === 'route' ? routeRows : areaRows;
  const pickedCameras = currentRows.slice(0, 8).map(camera => ({ id: String(camera.id), lat: camera.lat, lng: camera.lng }));
  const drawnPolygons = areas.map(shape => ({ id: shape.id, name: shape.name, geojson: shape.geojson, color: shape.color }));
  const routeForMap = routeCoordinates.length >= 2 ? {
    geometry: { type: 'LineString' as const, coordinates: routeCoordinates },
    from: { lat: routeCoordinates[0][1], lng: routeCoordinates[0][0] },
    to: { lat: routeCoordinates[routeCoordinates.length - 1][1], lng: routeCoordinates[routeCoordinates.length - 1][0] },
  } : null;

  const openCamera = useCallback((camera: CameraRecord) => {
    setCameraWall(previous => {
      if (previous.some(item => String(item.id) === String(camera.id))) return previous;
      if (previous.length >= 8) { setNotice('The camera wall holds up to eight feeds at once.'); return previous; }
      return [...previous, camera];
    });
  }, []);
  const openWall = useCallback((rows: CameraRecord[]) => {
    if (!rows.length) return;
    setCameraWall(rows.slice(0, 8));
    if (rows.length > 8) setNotice('Showing the first eight cameras. Narrow the area or route to inspect a different group.');
  }, []);
  const setIncidentAt = useCallback((lat: number, lng: number) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
    const pin = { lat, lng, createdAt: Date.now(), cameraIds: [] as string[] };
    setIncident(pin);
    setRecentIncidents(previous => [pin, ...previous.filter(item => Date.now() - item.createdAt <= RECENT_WINDOW_MS)].slice(0, 20));
    setFlyToLocation({ lat, lng, zoom: 11, ts: Date.now() });
    setMode('incident');
    setNotice('Location set. Nearby camera images are context, not incident verification.');
  }, []);

  const refreshIncident = useCallback(async () => {
    if (!incident) return;
    setRefreshing(true);
    try {
      const response = await fetch('/api/cctv?lat=' + encodeURIComponent(incident.lat) + '&lng=' + encodeURIComponent(incident.lng) + '&radius=' + radius, { cache: 'no-store' });
      if (!response.ok) throw new Error('Camera source returned HTTP ' + response.status);
      const body = await response.json();
      if (!Array.isArray(body.cameras)) throw new Error('Camera source returned an invalid response');
      const rows = body.cameras as CameraRecord[];
      setCameras(previous => mergeCameraCatalog(previous, rows) as CameraRecord[]);
      setIncident(previous => previous ? { ...previous, cameraIds: rows.map(camera => String(camera.id)) } : previous);
      setNotice('Nearby camera list refreshed from the source catalogue.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Camera refresh failed. Try again.');
    } finally { setRefreshing(false); }
  }, [incident, radius]);

  const completeDraw = useCallback((result: DrawResult) => {
    setDrawMode(null); setDrawProgress(null);
    if (result.kind === 'line') {
      setRouteCoordinates(result.coords as [number, number][]);
      setRouteDirection('forward'); setMode('route');
      setNotice('Path captured. Camera order follows the direction in which you drew it.');
      return;
    }
    const shape = toShape(result, areas, areas.length);
    const ring = areaRing(shape);
    if (shape.geojson.geometry.type !== 'Polygon' || shape.areaKm2 < 0.001 || !ring || !isSimpleRing(ring)) {
      setNotice('That boundary is too small, repeated, or self-crossing. Redraw a simple area.');
      return;
    }
    setAreas(previous => [...previous.filter(item => item.id !== shape.id), shape]);
    setSelectedAreaId(shape.id); setMode('area');
    setNotice('Area boundary saved in this workspace.');
  }, [areas]);

  const reverseRoute = () => {
    setRouteCoordinates(previous => [...previous].reverse());
    setRouteDirection(previous => previous === 'forward' ? 'reverse' : 'forward');
    setShowAllRouteCameras(false);
  };

  const loadPresetCorridor = async () => {
    const preset = PRESET_CORRIDORS.find(item => item.id === routePresetId);
    if (!preset) return;
    setLoadingPreset(true);
    try {
      const query = new URLSearchParams({ from: preset.from.lat + ',' + preset.from.lng, to: preset.to.lat + ',' + preset.to.lng, mode: 'auto' });
      const response = await fetch('/api/directions?' + query.toString(), { cache: 'no-store' });
      const body = await response.json();
      const route = body.routes?.[0] || body;
      const coordinates = route?.geometry?.coordinates;
      if (!response.ok || !Array.isArray(coordinates) || coordinates.length < 2 || coordinates.some((point: unknown) => !Array.isArray(point) || point.length < 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90)) throw new Error(body.error || 'The routing service did not return a usable road path.');
      setRouteCoordinates(coordinates as [number, number][]);
      setRouteDirection('forward');
      setShowAllRouteCameras(false);
      setShowDirections(false);
      setMode('route');
      setNotice(preset.label + ' loaded using the road-routing service.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not load this corridor. Try the route planner.'); }
    finally { setLoadingPreset(false); }
  };

  const saveCurrent = () => {
    const name = saveName.trim();
    if (!name) { setNotice('Enter a name before saving.'); return; }
    if (mode === 'route' && routeCoordinates.length >= 2) {
      const existing = saved.routes.find(item => item.name === name);
      if (!existing && !canAddSavedRoute(saved.routes.length)) { setNotice('Saved route limit reached. Delete an older route to make room.'); return; }
      setSaved(previous => {
        const old = previous.routes.find(item => item.name === name);
        return { ...previous, routes: [{ id: old?.id ?? makeId(), name, coordinates: routeCoordinates, savedAt: Date.now(), lastUsedAt: old?.lastUsedAt }, ...previous.routes.filter(item => item.name !== name)].slice(0, MAX_SAVED_ROUTES) };
      });
    } else if (mode === 'area' && selectedArea) {
      const existing = saved.areas.find(item => item.name === name);
      if (!existing && !canAddSavedArea(saved.areas.length)) { setNotice('Saved area limit reached. Delete an older area to make room.'); return; }
      setSaved(previous => {
        const old = previous.areas.find(item => item.name === name);
        return { ...previous, areas: [{ id: old?.id ?? makeId(), name, shape: { ...selectedArea, name }, savedAt: Date.now(), lastUsedAt: old?.lastUsedAt }, ...previous.areas.filter(item => item.name !== name)].slice(0, MAX_SAVED_AREAS) };
      });
    } else { setNotice('Create a route or area before saving.'); return; }
    setSaveName(''); setNotice('Saved on this device. No account required.');
  };

  const shareCurrent = async () => {
    const params = new URLSearchParams(); params.set('mode', mode);
    if (mode === 'incident' && incident) {
      params.set('lat', String(incident.lat)); params.set('lng', String(incident.lng));
      params.set('at', String(incident.createdAt)); params.set('cams', (incident.cameraIds.length ? incident.cameraIds : nearestCameras(cameras, [incident.lng, incident.lat], radius, 40).map(item => String(item.camera.id))).join(','));
    } else if (mode === 'route' && routeCoordinates.length >= 2) params.set('path', encode(routeCoordinates));
    else if (mode === 'area' && selectedArea) params.set('shape', encode(selectedArea));
    else { setNotice('Set a pin, draw a route, or define an area before sharing.'); return; }
    const url = window.location.origin + '/camera-intel?' + params.toString();
    try {
      if (navigator.share) await navigator.share({ title: 'OSIRIS camera observations', url });
      else { await navigator.clipboard.writeText(url); setCopied(true); window.setTimeout(() => setCopied(false), 1800); }
      setNotice('Share link ready. It restores the selected view and camera snapshot.');
    } catch {
      try { await navigator.clipboard.writeText(url); setCopied(true); window.setTimeout(() => setCopied(false), 1800); }
      catch { setNotice('Sharing is unavailable in this browser.'); }
    }
  };

  const deleteSaved = (kind: 'route' | 'area', id: string) => {
    if (kind === 'route') setSaved(previous => ({ ...previous, routes: previous.routes.filter(item => item.id !== id) }));
    else setSaved(previous => ({ ...previous, areas: previous.areas.filter(item => item.id !== id) }));
  };
  const savedItems = [
    ...saved.routes.map(item => ({ ...item, kind: 'route' as const })),
    ...saved.areas.map(item => ({ ...item, kind: 'area' as const })),
  ].sort((a, b) => (b.lastUsedAt ?? b.savedAt) - (a.lastUsedAt ?? a.savedAt));

  const modeCopy = {
    incident: { number: '01', title: 'Incident view', description: 'Inspect public camera observations around a location.' },
    route: { number: '02', title: 'Route view', description: 'Follow the path in travel direction and see where cameras stop.' },
    area: { number: '03', title: 'Area view', description: 'Define a boundary and inspect cameras inside and nearby.' },
  }[mode];

  return <main className="ci-shell" data-theme={uiTheme}>
    <div className="ci-map"><OsirisMap
      data={{ ...EMPTY_DATA, cameras: mapLayerVisible ? cameras : [] }} activeLayers={ACTIVE_LAYERS}
      projection="mercator" mapStyle="dark" theme="core" drawMode={drawMode} drawCommand={drawCommand}
      onDrawComplete={completeDraw} onDrawProgress={setDrawProgress}
      onDrawCancel={() => { setDrawMode(null); setDrawProgress(null); }}
      onEntityClick={entity => { if (entity?.type === 'cctv') openCamera(entity as CameraRecord); }}
      onRightClick={coords => setIncidentAt(coords.lat, coords.lng)}
      onMapCenter={coords => setMapCenter({ lat: coords.lat, lng: coords.lng })}
      onReady={() => setMapReady(true)} flyToLocation={flyToLocation}
      route={routeForMap} drawnPolygons={drawnPolygons} pickedCameras={pickedCameras}
    /></div>

    <header className="ci-topbar">
      <a className="ci-brand" href="/" aria-label="OSIRIS home"><span className="ci-brand-mark">O</span><span><strong>OSIRIS</strong><small>CAMERA INTELLIGENCE</small></span></a>
      <div className="ci-top-status"><span className={'ci-status-dot ' + (catalogueState === 'ready' ? 'is-ready' : '')} />
        <span>{catalogueState === 'loading' ? 'Loading camera catalogue' : catalogueState === 'error' ? 'Source unavailable' : cameras.length.toLocaleString() + ' cameras indexed'}</span>
        <span className="ci-status-divider" /><span>{mapReady ? 'Map ready' : 'Initialising map'}</span>
      </div>
      <div className="ci-top-actions">
        <button className="ci-theme-toggle" type="button" onClick={() => setUiTheme(value => value === 'dark' ? 'light' : 'dark')} aria-label={uiTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={uiTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
          {uiTheme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}<span>{uiTheme === 'dark' ? 'Light' : 'Dark'}</span>
        </button>
        <a className="ci-back-link" href="/">OSIRIS platform <ArrowRight size={14} /></a>
      </div>
    </header>

    <section className={'ci-workspace ' + (mobilePanelOpen ? 'panel-open' : 'panel-collapsed')}>
      <div className="ci-panel">
        <div className="ci-panel-heading"><div><span className="ci-eyebrow">PUBLIC CAMERA NETWORK</span><h1>See what cameras can show.</h1><p>One map. Three ways to inspect public observations.</p></div>
          <button className="ci-icon-button ci-mobile-close" onClick={() => setMobilePanelOpen(false)} aria-label="Collapse panel"><Minus size={17} /></button>
        </div>
        <nav className="ci-mode-switch" aria-label="Camera intelligence mode">
          <button className={mode === 'incident' ? 'active' : ''} onClick={() => { setMode('incident'); setDrawMode(null); }}><ShieldAlert size={16} /><span>Incident</span></button>
          <button className={mode === 'route' ? 'active' : ''} onClick={() => { setMode('route'); setDrawMode(null); }}><Route size={16} /><span>Route</span></button>
          <button className={mode === 'area' ? 'active' : ''} onClick={() => { setMode('area'); setDrawMode(null); }}><Focus size={16} /><span>Area</span></button>
        </nav>
        <div className="ci-mode-intro"><div className="ci-mode-title"><span>{modeCopy.number}</span><strong>{modeCopy.title}</strong></div><p>{modeCopy.description}</p></div>

        <AnimatePresence mode="wait"><motion.div key={mode} className="ci-mode-content" initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }} transition={{ duration: 0.16 }}>
          {mode === 'incident' && <>
            <div className="ci-action-row"><button className="ci-primary-button" onClick={() => setIncidentAt(mapCenter.lat, mapCenter.lng)}><Crosshair size={16} /> Set pin at map centre</button>
              <button className="ci-icon-button" title="Use device location" onClick={() => {
                if (!navigator.geolocation) { setNotice('Location is not supported by this browser.'); return; }
                navigator.geolocation.getCurrentPosition(position => setIncidentAt(position.coords.latitude, position.coords.longitude), () => setNotice('Location permission was not granted.'), { enableHighAccuracy: true, timeout: 10000 });
              }}><LocateFixed size={17} /></button></div>
            <div className="ci-paste-location"><input value={locationInput} onChange={event => setLocationInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { const point = parseMapLocation(locationInput); if (point) { setIncidentAt(point.lat, point.lng); setLocationInput(''); } else setNotice('Paste coordinates or a full Google Maps URL containing coordinates.'); } }} placeholder="Paste coordinates or Google Maps link" aria-label="Paste a map location" /><button onClick={() => { const point = parseMapLocation(locationInput); if (!point) { setNotice('Paste coordinates or a full Google Maps URL containing coordinates.'); return; } setIncidentAt(point.lat, point.lng); setLocationInput(''); }}>Use location</button></div>
            <p className="ci-hint">Long-press the map on mobile or right-click twice on desktop to drop a pin.</p>
            {recentIncidents.length > 0 && <div className="ci-recent-list"><span className="ci-eyebrow">RECENT PINS · LAST 2 HOURS</span>{recentIncidents.slice(0, 5).map((pin, index) => <button key={pin.createdAt + ':' + index} onClick={() => { setIncident(pin); setMode('incident'); setFlyToLocation({ lat: pin.lat, lng: pin.lng, zoom: 11, ts: Date.now() }); }}><span>{pin.lat.toFixed(3)}, {pin.lng.toFixed(3)}</span><small>{new Date(pin.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></button>)}</div>}
            {incident ? <>
              <div className="ci-location-card"><div><span className="ci-eyebrow">SELECTED LOCATION</span><strong>{incident.lat.toFixed(5)}, {incident.lng.toFixed(5)}</strong><small>Created {new Date(incident.createdAt).toLocaleString()}</small></div><button className="ci-icon-button" onClick={() => setIncident(null)} aria-label="Clear incident"><X size={16} /></button></div>
              <div className="ci-radius-control"><label htmlFor="ci-radius">Search radius</label><select id="ci-radius" value={radius} onChange={event => { setRadius(Number(event.target.value)); setIncident(previous => previous ? { ...previous, cameraIds: [] } : previous); }}><option value={5}>5 km</option><option value={8}>8 km</option><option value={15}>15 km</option><option value={30}>30 km</option><option value={50}>50 km</option></select></div>
              <div className="ci-stat-grid"><Stat label="NEARBY CAMERAS" value={String(incidentRows.length)} note="Nearest first" /><Stat label="IMAGE AGE" value={incidentRows.some(camera => typeof camera.imageTimestamp === 'number') ? 'Timestamped' : 'Unknown'} note="Capture time is shown per camera" /></div>
              <div className="ci-section-title"><strong>Nearby observations</strong><div className="ci-section-actions">
                {incidentRows.length > 1 && <button onClick={() => openWall(incidentRows)}><Layers3 size={13} /> Open camera wall</button>}
                <button onClick={refreshIncident} disabled={refreshing}><RefreshCw size={13} className={refreshing ? 'ci-spin' : ''} /> Refresh</button>
              </div></div>
              {incidentRows.length > 0 ? (
                <div className="ci-camera-list">
                  {incidentRows.map((camera, index) => (
                    <CameraRow key={camera.id} camera={camera} index={index} onOpen={openCamera} distance={formatDistance(camera.distanceKm || 0)} />
                  ))}
                </div>
              ) : (
                <div className="ci-empty">
                  <Camera size={21} />
                  <strong>{incident.cameraIds.length ? 'Restoring shared camera snapshot' : 'No public cameras within ' + radius + ' km'}</strong>
                  <span>{incident.cameraIds.length ? 'Waiting for the source catalogue to load those exact cameras.' : 'The indexed public camera catalogue has no observations inside this radius. This is a coverage gap, not evidence that the area is clear.'}</span>
                </div>
              )}
              {!incident.cameraIds.length && incidentOutside.length > 0 ? (
                <div className="ci-outside-results">
                  <div className="ci-section-title"><strong>Nearest outside the radius</strong><span>Outside selected search area</span></div>
                  <div className="ci-camera-list">
                    {incidentOutside.map((item, index) => (
                      <CameraRow key={item.camera.id} camera={item.camera} index={index} onOpen={openCamera} distance={formatDistance(item.distanceKm)} />
                    ))}
                  </div>
                </div>
              ) : null}
            </> : <div className="ci-empty ci-empty-start"><MapPin size={23} /><strong>Choose a location to begin</strong><span>Set a pin at the map centre, use your location, or long-press the map.</span></div>}
          </>}

          {mode === 'route' && <>
            <div className="ci-corridor-picker"><select aria-label="Major South African corridor" value={routePresetId} onChange={event => setRoutePresetId(event.target.value)}>{PRESET_CORRIDORS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select><button className="ci-secondary-button" onClick={loadPresetCorridor} disabled={loadingPreset}>{loadingPreset ? <RefreshCw size={14} className="ci-spin" /> : <Route size={14} />}{loadingPreset ? 'Loading road' : 'Load corridor'}</button></div>
            <div className="ci-action-row"><button className="ci-primary-button" onClick={() => setShowDirections(true)}><Route size={16} /> Plan road route</button>
              <button className="ci-secondary-button" onClick={() => { setDrawMode('line'); setDrawProgress(null); setShowDirections(false); setNotice('Trace the route on the map. Finish when you reach the destination.'); }}><Crosshair size={15} /> Draw path</button>
              <button className="ci-icon-button" onClick={() => setRouteCoordinates([])} title="Clear route"><Trash2 size={16} /></button></div>
            {showDirections && <div className="ci-directions-wrap"><DirectionsBar center={mapCenter} onRoute={route => {
              if (!route) return;
              setRouteCoordinates(route.geometry.coordinates);
              setRouteDirection('forward');
              setShowDirections(false);
              setMode('route');
              setNotice('Road route loaded from ' + route.provider + '. Cameras are ordered along the selected journey.');
            }} onLocate={(lat, lng, zoom) => setFlyToLocation({ lat, lng, zoom, ts: Date.now() })} onClose={() => setShowDirections(false)} /></div>}
            {drawMode === 'line' && <div className="ci-draw-controls"><span>{drawProgress?.vertices || 0} points · {(drawProgress?.lengthKm || 0).toFixed(1)} km</span><button onClick={() => setDrawCommand({ action: 'undo', seq: ++drawSeq.current })}>Undo</button><button disabled={!drawProgress?.closable} onClick={() => setDrawCommand({ action: 'finish', seq: ++drawSeq.current })}>Finish</button><button onClick={() => setDrawCommand({ action: 'cancel', seq: ++drawSeq.current })}>Cancel</button></div>}
            {routeResult ? <>
              <div className="ci-location-card"><div><span className="ci-eyebrow">ROUTE PATH</span><strong>{routeResult.routeLengthKm.toFixed(1)} km</strong><small>{routeResult.cameras.length} cameras within 3 km of path</small></div><button className="ci-icon-button" onClick={reverseRoute} aria-label="Reverse travel direction"><ArrowDownUp size={17} /></button></div>
              <div className="ci-stat-grid"><Stat label="CAMERAS / 100 KM" value={routeResult.camerasPer100Km.toFixed(1)} /><Stat label="LARGEST CAMERA GAP" value={formatDistance(routeResult.largestCameraGapKm)} /><Stat label="RECENT IMAGES" value={routeResult.recentCameraPercent === null ? 'Unknown' : routeResult.recentCameraPercent.toFixed(0) + '%'} note={routeResult.recentCameraPercent === null ? 'Source capture times unavailable' : 'Based on source capture times'} /><Stat label="DIRECTION" value={routeDirection === 'forward' ? 'Forward' : 'Reversed'} /></div>
              <div className="ci-coverage-note"><Activity size={15} /><span>Coverage describes camera positions only. It does not indicate road conditions or route safety.</span></div>
              <div className="ci-section-title"><strong>Along your route</strong><div className="ci-section-actions"><span>{routeRows.length} observations</span>{routeRows.length > 1 && <button onClick={() => openWall(routeRows)}><Layers3 size={13} /> Open route wall</button>}</div></div>
              {routeRows.length ? <><div className="ci-camera-list">{visibleRouteRows.map((camera, index) => <CameraRow key={camera.id} camera={camera} index={index} onOpen={openCamera} distance={formatDistance(camera.distanceAlongRouteKm || 0) + ' along · ' + formatDistance(camera.distanceKm || 0) + ' off'} />)}</div>{routeRows.length > 40 && <button className="ci-show-more" onClick={() => setShowAllRouteCameras(value => !value)}>{showAllRouteCameras ? 'Show first 40' : 'Show all ' + routeRows.length + ' cameras'}</button>}</>
                : <div className="ci-empty"><Camera size={21} /><strong>No cameras intersect this route corridor</strong><span>Draw a path closer to mapped camera locations to inspect a corridor.</span></div>}
            </> : <div className="ci-empty ci-empty-start"><Route size={23} /><strong>Trace the journey you want to inspect</strong><span>Draw a path on the map. Camera order follows the direction in which you draw it.</span></div>}
          </>}

          {mode === 'area' && <>
            <div className="ci-draw-mode-grid">
              {(['polygon', 'rectangle', 'circle'] as DrawMode[]).map(shape => <button key={shape} className={drawMode === shape ? 'active' : ''} onClick={() => { setDrawMode(shape); setDrawProgress(null); setNotice('Draw your boundary on the map.'); }}>
                {shape === 'polygon' ? <Pentagon size={16} /> : shape === 'rectangle' ? <Layers3 size={16} /> : <CircleDot size={16} />}
                {shape === 'polygon' ? 'Freeform' : shape === 'rectangle' ? 'Rectangle' : 'Radius'}
              </button>)}
            </div>
            {drawMode && drawMode !== 'line' && <div className="ci-draw-controls"><span>{drawProgress?.vertices || 0} points{drawProgress?.areaKm2 ? ' · ' + formatArea(drawProgress.areaKm2) : ''}</span><button onClick={() => setDrawCommand({ action: 'undo', seq: ++drawSeq.current })}>Undo</button><button disabled={!drawProgress?.closable} onClick={() => setDrawCommand({ action: 'finish', seq: ++drawSeq.current })}>Finish</button><button onClick={() => setDrawCommand({ action: 'cancel', seq: ++drawSeq.current })}>Cancel</button></div>}
            {selectedArea ? <>
              <div className="ci-location-card"><div><span className="ci-eyebrow">SELECTED BOUNDARY</span><strong>{selectedArea.name}</strong><small>{formatArea(selectedArea.areaKm2)} · {selectedArea.perimeterKm.toFixed(1)} km perimeter</small></div><button className="ci-icon-button" onClick={() => { setAreas(items => items.filter(item => item.id !== selectedArea.id)); setSelectedAreaId(null); }} aria-label="Remove area"><Trash2 size={16} /></button></div>
              <div className="ci-stat-grid"><Stat label="INSIDE AREA" value={String(areaResult.inside.length)} /><Stat label="NEAR OUTSIDE" value={String(areaResult.nearOutside.length)} note="Within 5 km of boundary" /></div>
              <div className="ci-coverage-note"><Activity size={15} /><span>Camera positions are grouped inside or near the boundary. This is not a safety assessment.</span></div>
              <div className="ci-section-title"><strong>{areaResult.inside.length ? 'Area observations' : 'Nearest outside the area'}</strong><div className="ci-section-actions"><span>{areaRows.length} cameras</span>{areaRows.length > 1 && <button onClick={() => openWall(areaRows)}><Layers3 size={13} /> Open area wall</button>}</div></div>
              {areaRows.length ? <div className="ci-camera-list">{areaRows.map((camera, index) => <CameraRow key={camera.id} camera={camera} index={index} onOpen={openCamera} distance={areaResult.inside.some(item => item.id === camera.id) ? 'Inside boundary' : formatDistance(camera.distanceKm || 0) + ' outside'} />)}</div>
                : <div className="ci-empty"><Camera size={21} /><strong>No public cameras found in the indexed catalogue</strong><span>No cameras are available inside or near this boundary. This is a coverage gap, not evidence that the area is clear.</span></div>}
            </> : <div className="ci-empty ci-empty-start"><Focus size={23} /><strong>Define an area to inspect</strong><span>Choose a shape, then draw on the map.</span></div>}
            {areas.length > 1 && <div className="ci-saved-shapes">{areas.map(shape => <button key={shape.id} className={selectedAreaId === shape.id ? 'active' : ''} onClick={() => setSelectedAreaId(shape.id)}>{shape.name}<span>{formatArea(shape.areaKm2)}</span></button>)}</div>}
          </>}
        </motion.div></AnimatePresence>

        <div className="ci-panel-footer">
          <div className="ci-save-line">
            {((mode === 'route' && routeResult) || (mode === 'area' && selectedArea)) && <><input value={saveName} onChange={event => setSaveName(event.target.value)} placeholder={mode === 'route' ? 'Name this route' : 'Name this area'} aria-label="Saved item name" /><button className="ci-icon-button" onClick={saveCurrent} title="Save on this device"><Bookmark size={16} /></button></>}
            <button className="ci-icon-button" onClick={shareCurrent} title="Share this view"><Share2 size={16} /></button>{copied && <span className="ci-copied"><Check size={13} /> Copied</span>}
          </div>
          <button className="ci-saved-toggle" onClick={() => setShowSaved(value => !value)}><Bookmark size={14} /> Saved routes & areas <ChevronDown size={14} className={showSaved ? 'ci-rotate' : ''} /></button>
          <AnimatePresence>{showSaved && <motion.div className="ci-saved-list" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
            {savedItems.length === 0 ? <p>No saved items on this device yet.</p>
              : savedItems.map(item => <div className="ci-saved-item" key={item.id}>
                <button onClick={() => {
                  if (item.kind === 'route') {
                    setRouteCoordinates(item.coordinates); setMode('route');
                    setSaved(previous => ({ ...previous, routes: previous.routes.map(route => route.id === item.id ? { ...route, lastUsedAt: Date.now() } : route) }));
                  } else {
                    setAreas(previous => [...previous.filter(shape => shape.id !== item.shape.id), item.shape]); setSelectedAreaId(item.shape.id); setMode('area');
                    setSaved(previous => ({ ...previous, areas: previous.areas.map(area => area.id === item.id ? { ...area, lastUsedAt: Date.now() } : area) }));
                  }
                  setShowSaved(false);
                }}>
                  {item.kind === 'route' ? <Route size={14} /> : <Focus size={14} />}{item.name}</button>
                <button onClick={() => deleteSaved(item.kind, item.id)} aria-label={'Delete ' + item.name}><Trash2 size={14} /></button>
              </div>)}
          </motion.div>}</AnimatePresence>
        </div>
      </div>
    </section>

    {!mobilePanelOpen && <button className="ci-mobile-reopen" onClick={() => setMobilePanelOpen(true)}><ChevronDown size={16} /> Open {mode} workspace</button>}
    <div className="ci-map-tools">
      <button className={mapLayerVisible ? 'active' : ''} onClick={() => setMapLayerVisible(value => !value)} title="Show or hide camera markers"><Camera size={16} /></button>
      <button onClick={() => setFlyToLocation({ lat: mapCenter.lat, lng: mapCenter.lng, zoom: 10, ts: Date.now() })} title="Recenter map"><Crosshair size={16} /></button>
      <button onClick={() => setMobilePanelOpen(value => !value)} title="Toggle workspace panel"><Maximize2 size={16} /></button>
    </div>

    {cameraWall.length > 0 && <CameraWall cameras={cameraWall} onClose={id => setCameraWall(previous => previous.filter(camera => String(camera.id) !== id))} onCloseAll={() => setCameraWall([])} onLocate={(lat, lng) => setFlyToLocation({ lat, lng, zoom: 12, ts: Date.now() })} />}
    <AnimatePresence>{notice && <motion.div className="ci-toast" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }}>{notice}<button onClick={() => setNotice('')} aria-label="Dismiss notice"><X size={14} /></button></motion.div>}</AnimatePresence>
    <div className="ci-map-attribution">Public camera sources · Image capture times may be unavailable · Not incident verification</div>
  </main>;
}
