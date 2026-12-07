import { frame } from "starhermit:engine";
import {
  connectGame, friends, onPlayerChange, player, rooms,
  type Friend, type GameSocket, type Room, type RoomInvite, type RoomSocket,
} from "starhermit:platform";
import type { Command, State } from "./classic.ts";

const ROOM_KIND = "cellular-party";
type Notice = "" | "failed" | "starting" | "invited" | "copied";
export const party = {
  room: null as Room | null,
  invites: [] as RoomInvite[],
  friends: [] as Friend[],
  notice: "" as Notice,
  loading: false,
  busy: false,
  connecting: false,
  connected: false,
  waiting: false,
};
interface PartyFrame {
  type: "cellular-party";
  seats: { id: string; userId: string }[];
  waiting: boolean;
  state: State;
}
let lobby = false;
let generation = 0;
let poll: ReturnType<typeof setTimeout> | null = null;
let roomSocket: RoomSocket | null = null;
let socket: GameSocket | null = null;
let connectTimeout: ReturnType<typeof setTimeout> | null = null;
let currentSession: string | null = null;
let latestTick = -1;
let complete = false;
let lastTargetAt = -Infinity;
let sentTarget: { x: number; y: number } | null = null;
let handlers: { state(state: State, playerId: string): void; exited(): void } | null = null;

export function setPartyHandlers(next: NonNullable<typeof handlers>): void { handlers = next; }

export function partyTotals(state: State): { motes: number; rivalCells: number; alive: number } {
  const totals = { motes: 0, rivalCells: 0, alive: 0 };
  for (const player of state.players) {
    if (player.kind !== "human") continue;
    const stats = state.stats[player.id];
    totals.motes += stats?.motes || 0;
    totals.rivalCells += stats?.rivalCells || 0;
    if (player.alive) totals.alive++;
  }
  return totals;
}

function closeRoomSocket(): void {
  const old = roomSocket;
  roomSocket = null;
  old?.close();
}

function clearConnectTimeout(): void {
  if (connectTimeout !== null) clearTimeout(connectTimeout);
  connectTimeout = null;
}

function leaveLocal(): void {
  lobby = false;
  generation++;
  if (poll !== null) clearTimeout(poll);
  poll = null;
  closeRoomSocket();
  clearConnectTimeout();
  const old = socket;
  socket = null;
  old?.close();
  currentSession = null;
  latestTick = -1;
  complete = false;
  lastTargetAt = -Infinity;
  sentTarget = null;
  Object.assign(party, { room: null, invites: [], friends: [], notice: "", loading: false,
    busy: false, connecting: false, connected: false, waiting: false });
}

export function leaveParty(): void {
  const roomId = party.room?.id;
  socket?.sendCommand({ type: "leave" });
  leaveLocal();
  if (roomId) void rooms.leave(roomId).catch(() => undefined);
}

async function refreshLobby(token: number): Promise<void> {
  if (!lobby || token !== generation || !player() || currentSession) return;
  const seenRoom = party.room?.id;
  const update = seenRoom ? rooms.get(seenRoom) : rooms.mine();
  const [room, invites] = await Promise.allSettled([update, rooms.invites()]);
  if (!lobby || token !== generation || currentSession) return;
  const first = party.loading;
  party.loading = false;
  if (invites.status === "fulfilled") party.invites = invites.value;
  if (room.status === "fulfilled" && !party.busy) {
    if (room.value && isPartyRoom(room.value) && (party.room?.id === seenRoom || !party.room)) adopt(room.value);
    else if (seenRoom && party.room?.id === seenRoom && !room.value) {
      party.room = null;
      closeRoomSocket();
    }
  }
  if (first && room.status === "rejected" && invites.status === "rejected") party.notice = "failed";
  if (token === generation && !currentSession) poll = setTimeout(() => { void refreshLobby(token); }, 1350);
}

function updateFriends(token: number): void {
  void friends.list().then((list) => {
    if (token === generation) party.friends = list;
  }, () => undefined);
}

function isPartyRoom(room: Room): boolean {
  const m = room.metadata;
  return !!m && typeof m === "object" && !Array.isArray(m) && m.kind === ROOM_KIND;
}

export function enterParty(): void {
  leaveLocal();
  lobby = true;
  if (!player()) return;
  party.loading = true;
  updateFriends(generation);
  void refreshLobby(generation);
}

onPlayerChange((signedIn) => {
  if (!lobby) return;
  if (currentSession && !signedIn) {
    leaveLocal();
    handlers?.exited();
  } else enterParty();
});

function adopt(room: Room): void {
  if (!lobby || !isPartyRoom(room)) return;
  if (room.status === "closed") {
    party.room = null;
    closeRoomSocket();
    return;
  }
  if (party.room?.id === room.id && party.room.gameSessionId && !room.gameSessionId) return;
  const same = party.room?.id === room.id;
  party.room = room;
  if (room.gameSessionId && room.gameSessionId !== currentSession) {
    connect(room.gameSessionId);
    return;
  }
  if (same && roomSocket) return;
  closeRoomSocket();
  try {
    const opening = rooms.connect(room.id);
    roomSocket = opening;
    opening.on("roster", next => { if (roomSocket === opening) adopt(next); });
    opening.on("stopped", () => { if (roomSocket === opening) roomSocket = null; });
  } catch { /* room polling remains active */ }
}

async function changeRoom(action: (alive: () => boolean) => Promise<void>): Promise<void> {
  if (!lobby || !player() || party.busy || currentSession) return;
  const token = generation;
  const alive = () => token === generation && lobby;
  party.busy = true;
  party.notice = "";
  try { await action(alive); }
  catch (error) {
    if (!alive()) return;
    party.notice = (error as { code?: string } | null)?.code === "server_starting" ? "starting" : "failed";
  } finally {
    if (alive()) party.busy = false;
  }
}

export function createPartyRoom(): void {
  void changeRoom(async (alive) => {
    const room = await rooms.create({
      teamCount: 1, seatsPerTeam: 2, isVisible: false, joinInProgress: false,
      backfillAiPlayers: false, metadata: { kind: ROOM_KIND },
    });
    if (!alive()) { void rooms.leave(room.id).catch(() => undefined); return; }
    adopt(room);
    if (room.status === "lobby") {
      const opened = await rooms.open(room.id);
      if (alive()) adopt(opened);
    }
  });
}

export function openPartyRoom(): void {
  const room = party.room;
  if (!room || room.status !== "lobby") return;
  void changeRoom(async (alive) => {
    const opened = await rooms.open(room.id);
    if (alive()) adopt(opened);
  });
}

export function joinPartyRoom(raw: string): void {
  const code = raw.trim().toUpperCase();
  if (!code) return;
  void changeRoom(async (alive) => {
    const joined = await rooms.joinByCode(code);
    if (!alive() || !isPartyRoom(joined)) {
      await rooms.leave(joined.id);
      if (alive()) party.notice = "failed";
      return;
    }
    adopt(joined);
  });
}

export function answerPartyInvite(id: string, accept: boolean): void {
  void changeRoom(async (alive) => {
    const room = accept ? await rooms.acceptInvite(id) : (await rooms.declineInvite(id), null);
    if (room && (!alive() || !isPartyRoom(room))) { await rooms.leave(room.id); return; }
    if (!alive()) return;
    party.invites = party.invites.filter(invite => invite.id !== id);
    if (room) adopt(room);
  });
}

export function invitePartyFriend(userId: string): void {
  const room = party.room;
  if (!room) return;
  void changeRoom(async (alive) => {
    await rooms.invite(room.id, userId);
    if (alive()) party.notice = "invited";
  });
}

export function leavePartyRoom(): void {
  const room = party.room;
  if (!room) return;
  void changeRoom(async (alive) => {
    await rooms.leave(room.id);
    if (alive()) {
      party.room = null;
      closeRoomSocket();
    }
  });
}

export function startPartyRoom(): void {
  const room = party.room;
  if (!room || room.status !== "open" || room.hostUserId !== player()?.userId ||
    room.participants.filter(seat => !seat.isAi).length !== 2) return;
  void changeRoom(async (alive) => {
    const started = await rooms.start(room.id);
    if (alive()) adopt(started);
  });
}

function connect(id: string): void {
  if (poll !== null) clearTimeout(poll);
  poll = null;
  currentSession = id;
  party.connecting = true;
  complete = false;
  latestTick = -1;
  let link: GameSocket;
  try { link = connectGame(id); }
  catch {
    connectionFailed();
    return;
  }
  socket = link;
  const sync = () => {
    if (socket !== link) return;
    sentTarget = null;
    lastTargetAt = -Infinity;
    link.sendCommand({ type: "sync" });
  };
  const stopped = () => {
    if (socket !== link || complete) return;
    connectionFailed();
  };
  connectTimeout = setTimeout(() => { if (socket === link && latestTick < 0) connectionFailed(); }, 12000);
  link.on("open", sync);
  link.on("resumed", sync);
  link.on("stopped", stopped);
  link.on("abandoned", stopped);
  link.on("disconnected", () => { if (socket === link && !complete) party.connected = false; });
  link.on("game", (incoming) => {
    if (socket !== link || !incoming || typeof incoming !== "object" || Array.isArray(incoming) || incoming.type !== ROOM_KIND) return;
    const event = incoming as unknown as PartyFrame;
    if (!event.state || !Array.isArray(event.seats) || event.state.tick < latestTick || complete) return;
    const account = player()?.userId;
    const seat = event.seats.find(entry => entry.userId === account);
    if (!seat || !event.state.stats[seat.id]) return;
    clearConnectTimeout();
    latestTick = event.state.tick;
    complete = event.state.phase === "terminal";
    party.connecting = false;
    party.connected = true;
    party.waiting = event.waiting;
    handlers?.state(event.state, seat.id);
  });
}

function connectionFailed(): void {
  leaveParty();
  const token = generation;
  handlers?.exited();
  setTimeout(() => {
    if (token !== generation) return;
    enterParty();
    party.notice = "failed";
  }, 750);
}

export function partyAction(cmd: Command): boolean {
  const link = socket;
  if (!link || !party.connected || complete) return false;
  if (cmd.type === "setTarget" && cmd.x != null && cmd.y != null) {
    const now = frame().time;
    const x = Math.round(cmd.x * 2) / 2, y = Math.round(cmd.y * 2) / 2;
    if (now - lastTargetAt < 0.03 || (sentTarget?.x === x && sentTarget.y === y)) return true;
    const sent = link.sendInput({ x, y });
    if (sent) { lastTargetAt = now; sentTarget = { x, y }; }
    return sent;
  }
  if (cmd.type === "split" || cmd.type === "eject") {
    return link.sendCommand({ type: cmd.type, ...(cmd.id ? { id: cmd.id } : {}) });
  }
  return false;
}
