// Calls to the waar Connect API (same origin, /api/v1). Sessions are cookies, sent automatically.
import type { Cue, FacePrefs, GatewayStatus, GuestPrefs, GuestScreen, GuestState, NdiOutSettings, OutputState, PublishedTrack, StaffState } from '@waar-connect/shared';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data;
}

// Test phase without passwords: the API serves the screen by the role in this header, taken from the path.
export function roleFromPath(path: string = location.pathname): 'producer' | 'engineer' | 'admin' {
  if (path.startsWith('/app/engineer')) return 'engineer';
  if (path.startsWith('/app/admin')) return 'admin';
  return 'producer';
}

function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  return fetch(`/api/v1${path}`, {
    method,
    headers: { 'x-wc-role': roleFromPath(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => readJson<T>(r));
}

// ---- guest side -------------------------------------------------------------------------------

export interface JoinInfo {
  guest: { id: string; displayName: string; language: string };
  pcr: { id: string; name: string };
  livekit: { url: string; token: string; identity: string };
  /** How this phone should connect unless something else was pushed to it; set per PCR by the engineer. */
  prefs?: GuestPrefs;
  /** The guest's screen as the admin designed it for the station. */
  screen?: GuestScreen;
}

export const resolveInvite = (token: string) => call<JoinInfo>('GET', `/invite/${encodeURIComponent(token)}`);

export async function getServerTime(): Promise<number> {
  const res = await fetch('/api/time', { cache: 'no-store' }).catch(() => null);
  if (res?.ok) return ((await res.json()) as { now: number }).now;
  const head = await fetch('/api/v1/health', { cache: 'no-store' });
  const date = head.headers.get('date');
  return date ? new Date(date).getTime() : Date.now();
}

/** Round trip to the API in milliseconds, best of three. */
export async function measureRtt(): Promise<number> {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    await fetch('/api/v1/health', { cache: 'no-store' });
    best = Math.min(best, performance.now() - t0);
  }
  return Math.round(best);
}

// ---- staff side -------------------------------------------------------------------------------

export type UserRole = 'admin' | 'producer' | 'engineer';
export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface PcrSettings {
  slots: number;
  ifbAllowed: boolean;
  /** A guest goes to the studio, and on air, only after the engineer approved them. */
  approval: boolean;
  languages: string[];
  outputNames: string[];
  /** NDI source the gateway publishes as the return feed; null = the return feed page on the studio PC. */
  returnSource: string | null;
  /** Height of the return picture (1080, 720, 540, 360); null = the gateway's default. */
  returnHeight: number | null;
  /** Bitrate cap of the return picture, kbit/s; null = the gateway's default. */
  returnKbps: number | null;
  /** How a guest's phone connects by default: codec order, picture, bitrate. */
  guest: GuestPrefs;
  /** The producer's face camera as it is sent. */
  face: FacePrefs;
  /** Every slot out as an NDI source, and its format. */
  ndiOut?: NdiOutSettings;
}
/** The gateway as the API knows it: set up at all, and its last report if one came recently. */
export interface GatewayView {
  configured: boolean;
  status: GatewayStatus | null;
  /** NDI sender addresses the admin listed; discovery asks them beyond mDNS. */
  extraIps: string[];
}
export interface Pcr {
  id: string;
  name: string;
  settings: PcrSettings;
  livekitRoom: string;
  archivedAt: string | null;
  createdAt: string;
}
export interface Contact {
  id: string;
  displayName: string;
  casparName: string | null;
  language: string;
  phone: string | null;
  whatsapp: string | null;
  telegram: string | null;
  skype: string | null;
  email: string | null;
  other: string | null;
  notes: string | null;
  updatedAt: string;
  createdAt: string;
}
export type ContactInput = Partial<Omit<Contact, 'id' | 'updatedAt' | 'createdAt'>> & { displayName: string };
export interface Invite {
  token: string;
  url: string;
  expiresAt: string;
  uses: number;
  maxUses: number;
}
export interface GuestRecord {
  id: string;
  pcrId: string;
  contactId: string | null;
  identity: string;
  displayName: string;
  language: string;
  invites: Invite[];
}
export interface PcrView {
  pcr: Pcr;
  guests: GuestRecord[];
}
export interface RoomSnapshot {
  room: string;
  guests: GuestState[];
  staff: StaffState[];
  outputs: OutputState[];
  monitors: string[];
  connected: string[];
  studioConnected: boolean;
  ifbOverride: string[];
  tracks: PublishedTrack[];
}
export interface StaffJoin {
  url: string;
  token: string;
  identity: string;
  room: string;
  role: 'producer' | 'engineer';
}
export interface KioskToken {
  url: string;
  token: string;
  identity: string;
  room: string;
  pcrName: string;
}

export type RoomAction =
  | { type: 'admit'; guest: string }
  | { type: 'mv'; guest: string; on: boolean }
  | { type: 'studioSound'; guest: string; on: boolean }
  | { type: 'program'; guest: string; on: boolean }
  | { type: 'slot'; guest: string; slot: number | null }
  | { type: 'ready'; guest: string; on: boolean }
  | { type: 'handoff'; guest: string }
  | { type: 'tally'; guest: string; tally: 'standby' | 'onair' }
  | { type: 'bringBack'; guest: string }
  | { type: 'kick'; guest: string }
  | { type: 'ifb'; guest: string; on: boolean }
  | { type: 'talk'; to: 'none' | 'all' | string[] }
  | { type: 'face'; guest: string | null }
  | { type: 'cue'; to: string | 'all'; text: string }
  | { type: 'command'; guest: string; command: Record<string, unknown> };

export const login = (email: string, password: string) => call<{ user: User }>('POST', '/auth/login', { email, password });
export const logout = () => call<{ ok: true }>('POST', '/auth/logout');
export const me = () => call<{ user: User; open?: boolean }>('GET', '/me');

export const listPcrs = () => call<{ pcrs: Pcr[] }>('GET', '/pcrs');
export const getPcr = (id: string) => call<PcrView>('GET', `/pcrs/${id}`);
export const createPcr = (name: string, settings?: Partial<PcrSettings>) => call<{ pcr: Pcr }>('POST', '/pcrs', { name, settings });
export const updatePcr = (id: string, patch: { name?: string; settings?: Partial<PcrSettings> }) => call<{ pcr: Pcr }>('PATCH', `/pcrs/${id}`, patch);
export const archivePcr = (id: string) => call<{ pcr: Pcr }>('POST', `/pcrs/${id}/archive`);

export const listContacts = (q = '') => call<{ contacts: Contact[] }>('GET', `/contacts${q ? `?q=${encodeURIComponent(q)}` : ''}`);
export const createContact = (input: ContactInput) => call<{ contact: Contact }>('POST', '/contacts', input);
export const updateContact = (id: string, patch: Partial<ContactInput>) => call<{ contact: Contact }>('PATCH', `/contacts/${id}`, patch);
export const deleteContact = (id: string) => call<{ ok: true }>('DELETE', `/contacts/${id}`);

export const seatGuest = (pcrId: string, body: { contactId: string } | { displayName: string; language: string }) =>
  call<{ guest: GuestRecord; existing: boolean }>('POST', `/pcrs/${pcrId}/guests`, body);
export const deleteGuest = (guestId: string) => call<{ ok: true }>('DELETE', `/guests/${guestId}`);
export const createInvite = (guestId: string) => call<Invite>('POST', `/guests/${guestId}/invite`, {});
export const revokeInvite = (token: string) => call<{ ok: true }>('POST', `/invites/${encodeURIComponent(token)}/revoke`);

export const joinPcr = (id: string) => call<StaffJoin>('POST', `/pcrs/${id}/join`);
export const getRoom = (id: string) => call<{ snapshot: RoomSnapshot; face?: FacePrefs }>('GET', `/pcrs/${id}/room`);
export const act = (id: string, action: RoomAction) => call<{ snapshot: RoomSnapshot }>('POST', `/pcrs/${id}/room/actions`, action);
export const outputToken = (id: string, slot: number) => call<KioskToken & { slot: number; name: string }>('POST', `/pcrs/${id}/outputs/${slot}/token`);
export const studioToken = (id: string) => call<KioskToken>('POST', `/pcrs/${id}/studio-token`);
export const gatewayStatus = () => call<GatewayView>('GET', '/gateway/status');
/** The guest's screen, one design for the whole station. */
export const getScreen = () => call<{ screen: GuestScreen }>('GET', '/screen');
export const saveScreen = (screen: GuestScreen) => call<{ screen: GuestScreen }>('PUT', '/screen', { screen });
/** The producer's ready-made cues, each with its text per language. */
export const listCues = () => call<{ cues: Cue[] }>('GET', '/cues');
export const saveCues = (cues: Cue[]) => call<{ cues: Cue[] }>('PUT', '/cues', { cues });
export const setDiscovery = (extraIps: string[]) => call<{ extraIps: string[] }>('PUT', '/gateway/discovery', { extraIps });

/** Temporary, test phase: the server's CPU, memory and graphics card for the staff top bar. */
export interface SystemLoad {
  at: number;
  cpuPct: number;
  cores: number;
  load1: number;
  memUsedMb: number;
  memTotalMb: number;
  /** The server's graphics card; null or absent when it has none. `pct` is its busiest engine. */
  gpu?: { name: string; pct: number; gpuPct: number; decPct: number; encPct: number; memUsedMb: number; memTotalMb: number; tempC: number | null } | null;
}
export const systemLoad = () => call<SystemLoad>('GET', '/system');
