import { showCursor } from "./cursor.ts";
import { withLanguageRender as __l10nRender } from "./l10n/menu.ts";
// Cellular Drift on the StarHermit engine: the entry module (starhermit.txt
// engine.entry), played natively by the StarHermit client and in browsers by
// the engine's web runtime. The rules, content and save model are the
// browser build's unchanged js/rules.js, js/content.js and js/store.js; this
// module is what js/app.js did around them — the screen flow (title ⇄ help;
// title → modes → lessons | journey | daily | practice | challenges → play
// ⇄ pause → results), every mode funnelled through startRound, steering by
// pointer, touch, keys and stick, Split / Eject / Hint, the event audio and
// shake from per-tick stat diffs, the adaptive music and danger ping, the
// results with progression, achievements, the device board and score
// posting, and the lifecycle — with the screens and HUD drawn by screens.ts
// (starhermit:ui) and the dish by render.ts (starhermit:scene).
//
// The simulation clock is the runtime's fixed steps at the rules' 30 Hz
// TICK_RATE: a tick every step, only while the round is active and not
// paused, so a hidden window and a slow frame never move the round, and
// play scripts replay exactly.
import { frame, levelSettings, onFixedUpdate, onPreferencesChange, onQuit, onRender, onResume, onStart, onSuspend, onUpdate, preferences, setFixedRate, setTargetFps } from "starhermit:engine";
import { onAction, onPointerButton, onPointerMove, onTouch, primaryPointer, value } from "starhermit:input";
import * as ui from "starhermit:ui";
import { onSessionEnded } from "starhermit:platform";
import { Content as C, Rules as R, type Breakdown, type Command, type Content, type State } from "./classic.ts";
import * as audio from "./audio.ts";
import { N, T } from "./i18n.ts";
import * as platform from "./platform.ts";
import { lookFor } from "./quality.ts";
import * as render from "./render.ts";
import { drawScreens, hudBlocks, loadArt, sprintControl } from "./screens.ts";
import { applyPalette, initStyles } from "./style.ts";
import { enterParty, leaveParty, party, partyAction, partyTotals, setPartyHandlers } from "./party.ts";

export type ScreenName = "title" | "help" | "modes" | "lessons" | "journey" | "daily" | "practice" | "challenge" | "featured" | "party" | "hud" | "pause" | "result";
export type Mode = "learn" | "journey" | "daily" | "practice" | "challenge" | "featured" | "party";
export interface ResultsView {
  headline: string; bd: Breakdown; players: number; earned: string[];
  lb: { pending: boolean; posted: boolean; rank: number | null } | null;
  team?: { motes: number; rivalCells: number };
}

export const app = {
  screen: "title" as ScreenName,
  /** Frame the screen opened on (the action that opened it must not also close it). */
  openedFrame: 0,
  focusNext: true,
  results: null as ResultsView | null,
  /** The caption strip: hints, refused actions, and (with Captions on) sound cues. */
  caption: null as { text: string; until: number } | null,
};
export let game: State | null = null;
export let paused = false;
export let currentContent: Content | null = null;
export let currentMode: Mode = "learn";
export let controlledPlayerId = "p0";
export let sprinting = false;
export const settings = platform.settings;
const now = (): number => frame().time;

let terminalShown = false;
let sessionId = "";
let roundStartedAt = 0;
let cmdSeq = 0;
let hintUntil = 0;
let lastDangerTick = -1e9;
let partyFrameAt = 0;
let prevStats: { motes: number; pellets: number; rivalCells: number; splits: number; ejects: number; barbBursts: number; merges: number } | null = null;
let observedElimination = false;
let sprintTouchId: number | null = null;
let sprintPointer = false;
let sprintMassSpent = 0;
let sprintNoticeUntil = 0;
const PARTY_CONTENT: Content = {
  id: "party-culture", name: "Party Dish", seed: "party", theme: "lagoon", params: {},
};

/** One toast at a time; over the results / pause screens the bottom holds their buttons, so it shows at the top. */
let shownToast: ui.Toast | null = null;
export function toast(text: string, seconds = 3.5): void {
  shownToast?.dismiss();
  const top = app.screen === "result" || app.screen === "pause";
  shownToast = ui.toast!(text, { duration: seconds, style: ["toast", "toast-text"], dismissible: false, position: top ? "top" : "bottom", offset: top ? 0 : 8 });
}
function caption(text: string, seconds: number): void {
  app.caption = { text, until: now() + seconds };
  ui.announce(text);
}
audio.setOnCaption((key) => { if (settings.captions) caption(T(key), 1.6); });

// ------------------------------------------------------------------ screens
export function showScreen(name: ScreenName): void {
  app.screen = name;
  app.openedFrame = frame().frame;
  // keyboard users land on the first control of the newly shown screen; the
  // HUD is the exception: focus there would take Space from Split
  app.focusNext = name !== "hud";
  if (name === "hud") ui.setFocus(null);
}
export function showTitle(): void { showScreen("title"); }
export function showModeSelect(): void { showScreen("modes"); }

/** The daily of the platform's day (the device's UTC date while offline). */
export function today(): Content { return C.dailyFor(platform.now()); }

// ------------------------------------------------------------------ the round
/** Every mode starts here. */
export function startRound(content: Content, mode: Mode): void {
  if (currentMode === "party") leaveParty();
  currentContent = content;
  currentMode = mode;
  controlledPlayerId = "p0";
  resetSprint();
  game = R.createGame(C.toConfig(content, { mode }));
  paused = false;
  terminalShown = false;
  prevStats = null;
  observedElimination = false;
  hintUntil = 0;
  lastDangerTick = -1e9;
  app.caption = null;
  sessionId = "s-" + Date.now().toString(36) + "-" + game.seed.toString(36);
  roundStartedAt = now();
  applyTheme();
  render.setDecorSeed(game.seed);
  audio.setSeed(game.seed || 1);
  audio.play("go");
  const goal = game.config.goal;
  if (goal.type === "reach-marker") render.setMarker(goal.x || 0, goal.y || 0, goal.radius || 40);
  else render.setMarker(null);
  render.setHint(null);
  render.syncState(game, controlledPlayerId);
  const c = R.centroid(game, controlledPlayerId);
  if (c) render.snapCamera(c.x, c.y);
  showScreen("hud");
}
export function retry(): void {
  if (currentMode === "party") { openParty(); return; }
  if (currentContent) startRound(currentContent, currentMode);
}
export function endSession(): void {
  stopSprint();
  if (currentMode === "party") leaveParty();
  game = null;
  paused = false;
  render.setMarker(null);
  render.setHint(null);
}
export function leaveRound(): void { endSession(); showModeSelect(); }
export function openParty(): void {
  endSession();
  currentMode = "party";
  currentContent = PARTY_CONTENT;
  showScreen("party");
  enterParty();
}

setPartyHandlers({
  state(state, playerId): void {
    if (currentMode !== "party") return;
    const fresh = game === null;
    partyFrameAt = now();
    game = state;
    controlledPlayerId = playerId;
    if (fresh) {
      paused = terminalShown = observedElimination = false;
      prevStats = null;
      roundStartedAt = now();
      app.caption = null;
      applyTheme();
      render.setDecorSeed(state.seed);
      audio.setSeed(state.seed || 1);
      audio.play("go");
      const center = R.centroid(state, playerId);
      if (center) render.snapCamera(center.x, center.y);
      showScreen("hud");
    }
    render.syncState(state, playerId, fresh);
    afterTick();
    if (state.phase === "terminal" && !terminalShown) showResults();
  },
  exited(): void {
    if (currentMode !== "party") return;
    game = null;
    paused = false;
    resetSprint();
    if (app.screen === "hud" || app.screen === "pause") showScreen("party");
  },
});

export function pauseGame(): void {
  if (!game || game.phase !== "active" || paused) return;
  stopSprint();
  paused = true;
  audio.play("ui");
  showScreen("pause");
}
export function resumeGame(): void {
  if (!paused) return;
  paused = false;
  audio.play("ui");
  showScreen("hud");
}

export function inPlay(): boolean {
  return !!game && game.phase === "active" && !paused && app.screen === "hud" &&
    (currentMode !== "party" || party.connected && !party.waiting);
}

/** Plain-language reasons for refused actions (rules.js reason ids). */
const REASONS: Record<string, string> = {
  "round-over": N("the round is over"), eliminated: N("you were absorbed"), "split-disabled": N("splitting is off in this round"),
  "cells-too-small-or-cooling": N("your cells are too small or still cooling down"), "no-cells": N("you have no cells"),
  "cell-limit": N("you already have the most cells allowed"), "eject-disabled": N("ejecting is off in this round"),
  cooling: N("still cooling down"), "cells-too-small": N("your cells are too small"), "unknown-command": N("that action is not available"),
};
export function doAction(type: "split" | "eject"): void {
  if (!inPlay() || !game) return;
  const res = dispatchCommand({ type, id: "c" + ++cmdSeq });
  if (!res.ok && res.reason !== "duplicate") {
    const reason = res.reason ?? "unknown-command";
    // invalid-action explanation, always shown
    caption(T(type === "split" ? N("Cannot split: {reason}") : N("Cannot eject: {reason}"), { reason: T(REASONS[reason] ?? reason.replace(/-/g, " ")) }), 1.6);
  }
}
function dispatchCommand(command: Command): { ok: boolean; reason?: string } {
  if (!game) return { ok: false };
  if (currentMode === "party") return { ok: partyAction(command) };
  return R.applyCommand(game, controlledPlayerId, command);
}
function resetSprint(): void {
  sprinting = sprintPointer = false;
  sprintTouchId = null;
  sprintMassSpent = sprintNoticeUntil = 0;
}
function setSprinting(active: boolean): void {
  if (!game || !game.config.sprintEnabled || sprinting === active) return;
  if (!dispatchCommand({ type: "sprint", active }).ok && active) return;
  if (active) sprintMassSpent = 0;
  else sprintNoticeUntil = now() + 1.4;
  sprinting = active;
}
export function visibleSprintSpend(): number {
  return sprinting || now() < sprintNoticeUntil ? sprintMassSpent : 0;
}
export function approachingGlass(): boolean {
  if (!game?.config.fatalGlass) return false;
  const warningRadius = game.arena.radius - render.GLASS_WARNING_DEPTH;
  return R.cellsOf(game, controlledPlayerId).some(cell => Math.hypot(cell.x, cell.y) + R.radiusOf(cell.mass) >= warningRadius);
}
function stopSprint(): void {
  setSprinting(false);
  resetSprint();
}
function updateSprint(): void {
  setSprinting(inPlay() && (sprintPointer || sprintTouchId !== null || value("sprint") > 0.25));
}
export function showHint(): void {
  if (!game || game.phase !== "active" || paused) return;
  const h = R.hint(game, controlledPlayerId);
  audio.play("hint");
  caption(T(h.text), 2.6);
  if (h.x != null) {
    render.setHint(h.x, h.y ?? 0);
    hintUntil = now() + 2.6;
  }
}

function steerToWorld(x: number, y: number): void {
  if (!inPlay() || !game) return;
  dispatchCommand({ type: "setTarget", x, y });
}
/** Keys and the stick: the target 260 units from the centroid in the held direction. */
function applyStickSteering(): void {
  if (!game) return;
  const dx = value("right") - value("left");
  const dy = value("up") - value("down");
  const len = Math.hypot(dx, dy);
  if (len < 0.2) return;
  const c = R.centroid(game, controlledPlayerId);
  if (!c) return;
  const k = Math.min(1, len) / len;
  steerToWorld(c.x + dx * k * 260, c.y + dy * k * 260);
}

/** The camera's focus: the player's centroid, zoomed by its largest cell; a marker goal frames the marker too. */
function computeFocus(): render.Focus | null {
  if (!game) return null;
  let spectated: string | undefined = controlledPlayerId;
  if (!game.players.find(player => player.id === controlledPlayerId)?.alive) {
    if (currentMode === "party") spectated = game.players.find(player => player.kind === "human" && player.alive)?.id;
    else if (game.config.elimination) {
      const living = new Set(game.players.filter(player => player.alive).map(player => player.id));
      spectated = R.rankings(game).find(player => living.has(player.playerId))?.playerId;
    }
  }
  if (!spectated) return null;
  const c = R.centroid(game, spectated);
  if (!c) return null;
  let big = 0;
  for (const cell of R.cellsOf(game, spectated)) if (cell.mass > big) big = cell.mass;
  const focus: render.Focus = { x: c.x, y: c.y, radius: R.radiusOf(Math.max(big, R.START_MASS)) };
  const g = game.config.goal;
  if (g && g.type === "reach-marker" && game.phase === "active") focus.include = { x: g.x || 0, y: g.y || 0, radius: (g.radius || 40) * 1.15 };
  return focus;
}

/** Per tick: event audio and shake from the player's stat diffs, the music's intensity and the danger ping. */
function afterTick(): void {
  if (!game) return;
  const st = game.stats[controlledPlayerId];
  if (!st) return;
  if (sprinting) {
    for (const event of game.movementEvents ?? []) {
      if (event.type === "sprint-trail" && event.playerId === controlledPlayerId) sprintMassSpent += event.mass ?? 0;
    }
  }
  const loss = game.players.find(player => player.id === controlledPlayerId)?.eliminatedBy;
  if (loss && !observedElimination) {
    observedElimination = true;
    caption(loss === "glass" ? T("The glass burst your cell.") : loss === "barb"
      ? T("A barb popped your last cell.") : T("Pressure drained your last cell."), 2.4);
    render.shake(4);
  }
  if (prevStats) {
    if (st.motes > prevStats.motes) audio.play("absorb");
    if (st.pellets > prevStats.pellets) audio.play("pellet");
    if (st.rivalCells > prevStats.rivalCells) { audio.play("absorbBig"); render.shake(2.5); }
    if (st.splits > prevStats.splits) audio.play("split");
    if (st.ejects > prevStats.ejects) audio.play("eject");
    if (st.barbBursts > prevStats.barbBursts) { audio.play("burst"); render.shake(4); }
    if ((st.merges || 0) > prevStats.merges) audio.play("merge");
  }
  prevStats = { motes: st.motes, pellets: st.pellets, rivalCells: st.rivalCells, splits: st.splits, ejects: st.ejects, barbBursts: st.barbBursts, merges: st.merges || 0 };
  if (game.tick % 15 === 0) {
    const h = R.hint(game, controlledPlayerId);
    const goal = game.config.goal;
    const massFrac = goal.mass ? Math.min(1, R.playerMass(game, controlledPlayerId) / goal.mass) : 0.3;
    audio.setIntensity(h.action === "flee" ? 1 : 0.2 + massFrac * 0.5);
    if (h.action === "flee" && game.tick - lastDangerTick > 2.2 * R.TICK_RATE) {
      lastDangerTick = game.tick;
      audio.play("danger");
    }
  }
}

// ------------------------------------------------------------------ results
function showResults(): void {
  if (!game || !currentContent) return;
  terminalShown = true;
  const g = game;
  const bd = R.scoreBreakdown(g, controlledPlayerId);
  const durationMs = Math.round((now() - roundStartedAt) * 1000);
  const reason = g.terminalReason;
  if (currentMode === "party") {
    audio.play(reason === "party-win" ? "win" : reason === "time-up" ? "timeup" : "lose");
    app.results = {
      headline: reason === "party-win" ? N("Party goal complete!") : reason === "time-up" ? N("Time up") : N("Your party was absorbed"),
      bd, players: g.players.length, earned: [], lb: null, team: partyTotals(g),
    };
    showScreen("result");
    return;
  }
  const player = g.players.find(participant => participant.id === controlledPlayerId)!;
  const lastCell = reason === "last-cell" && g.winnerId === controlledPlayerId;
  let headline = N("Round over");
  if (reason === "goal-complete") headline = N("Goal complete!");
  else if (lastCell) headline = N("Last cell drifting — you win!");
  else if (player.eliminatedBy === "glass") headline = N("The glass burst your cell.");
  else if (player.eliminatedBy === "pressure") headline = N("Pressure drained your last cell.");
  else if (player.eliminatedBy === "barb") headline = N("A barb popped your last cell.");
  else if (reason === "last-cell") headline = N("A rival was the last cell.");
  else if (reason === "draw") headline = N("Nothing survived the dish.");
  else if (reason === "time-up") headline = bd.objectiveMet ? N("Time up — goal held!") : N("Time up");
  else if (reason === "eliminated") headline = N("You were absorbed");
  else if (reason === "constraint-violated") headline = N("Constraint broken — no rival absorbs allowed");
  else if (reason === "surrender") headline = N("Surrendered");
  if (reason === "goal-complete" || lastCell) audio.play("win");
  else if (reason === "time-up") audio.play("timeup");
  else audio.play("lose");

  // progress per mode, lifetime stats
  const prog = platform.progress;
  const won = reason === "goal-complete" || lastCell || (reason === "time-up" && bd.objectiveMet);
  const id = g.config.contentId;
  if (currentMode === "learn" && won) prog.lessonsDone[id] = true;
  if (currentMode === "journey" && won) {
    const stars = 1 + (g.tick <= (currentContent.parTicks || Infinity) ? 1 : 0) + (player.invalidCount === 0 ? 1 : 0);
    prog.journeyStars[id] = Math.max(prog.journeyStars[id] || 0, stars);
    prog.journeyBest[id] = Math.max(prog.journeyBest[id] || 0, bd.total);
  }
  if (currentMode === "practice" && won) prog.practiceDone[id] = true;
  if (currentMode === "challenge" || currentMode === "featured") {
    if (won) prog.challengeDone[id] = true;
    prog.challengeBest[id] = Math.max(prog.challengeBest[id] || 0, bd.total);
  }
  if (currentMode === "daily") {
    const day = currentContent.day || id;
    prog.dailiesDone[day] = Math.max(prog.dailiesDone[day] || 0, bd.total);
    const streak = prog.dailyStreak;
    if (streak.last !== day) {
      const y = new Date(new Date(day + "T00:00:00Z").getTime() - 86400000).toISOString().slice(0, 10);
      streak.count = streak.last === y ? streak.count + 1 : 1;
      streak.last = day;
    }
  }
  const lt = prog.stats;
  lt.rounds++;
  if (bd.objectiveMet) lt.goals++;
  if (g.winnerId === controlledPlayerId) lt.wins++;
  const stats = g.stats[controlledPlayerId]!;
  lt.massAbsorbed += Math.round(stats.rivalMass);
  lt.cellsAbsorbed += stats.rivalCells;
  lt.splits += stats.splits;
  lt.playMs += durationMs;

  // achievements (idempotent, local — part of the cloud-saved progress)
  const defs: [string, () => boolean, string][] = [
    ["first-round", () => lt.rounds >= 1, N("First drift")],
    ["first-goal", () => lt.goals >= 1, N("Objective met")],
    ["first-win", () => lt.wins >= 1, N("Arena champion")],
    ["rounds-25", () => lt.rounds >= 25, N("Persistent cell")],
    ["cells-250", () => lt.cellsAbsorbed >= 250, N("Absorber")],
    ["splits-100", () => lt.splits >= 100, N("Divider")],
  ];
  const earned: string[] = [];
  for (const [key, test, label] of defs) {
    if (!prog.achievements[key] && test()) { prog.achievements[key] = Date.now(); earned.push(label); }
  }
  platform.persist();
  if (earned.length) audio.play("achievement");

  // the device's board, and the platform's when signed in (every round outside Learn)
  platform.addBoardEntry({ contentId: id, score: bd.total, objective: !!bd.objectiveMet, invalid: player.invalidCount, durationMs, sessionId });
  const view: ResultsView = { headline, bd, players: g.players.length, earned, lb: null };
  if (platform.signedIn() && currentMode !== "learn") {
    view.lb = { pending: true, posted: false, rank: null };
    void platform.postLeaderboard(bd.total).then((r) => { view.lb = { pending: false, posted: r.posted, rank: r.rank }; });
  }
  app.results = view;
  showScreen("result");
}

// ------------------------------------------------------------------ input
onAction((e) => {
  if (!e.pressed || ui.capturingKeys()) return;
  const fresh = frame().frame !== app.openedFrame;
  switch (e.action) {
    case "pause":
      if (!fresh) break;
      if (paused && app.screen === "pause") resumeGame();
      else if (game && game.phase === "active" && app.screen === "hud") pauseGame();
      else back();
      break;
    case "split": if (inPlay()) { ui.setFocus(null); doAction("split"); } break;
    case "eject": if (inPlay()) { ui.setFocus(null); doAction("eject"); } break;
    case "hint": if (inPlay()) { ui.setFocus(null); showHint(); } break;
    case "sprint": if (inPlay()) ui.setFocus(null); break;
    case "up": case "down": case "left": case "right": if (inPlay()) ui.setFocus(null); break;
    default: break;
  }
});
/** Escape on a menu: one screen back (the title stays). */
function back(): void {
  switch (app.screen) {
    case "help": case "modes": showTitle(); break;
    case "lessons": case "journey": case "daily": case "practice": case "challenge": case "featured": showModeSelect(); break;
    case "party": leaveRound(); break;
    case "result": audio.play("ui"); endSession(); showModeSelect(); break;
    default: break;
  }
}
function steerFromPixel(x: number, y: number): void {
  if (!inPlay()) return;
  for (const r of hudBlocks) if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) return;
  const w = render.screenToWorld(x, y);
  steerToWorld(w.x, w.y);
}
// Keep mouse movement and the existing solo pointer behavior. A party also
// reads touch directly so a stationary press can send a target over the socket.
onPointerMove((x, y) => steerFromPixel(x, y));
function overSprint(x: number, y: number): boolean {
  return !!sprintControl && x >= sprintControl.x && x <= sprintControl.x + sprintControl.width
    && y >= sprintControl.y && y <= sprintControl.y + sprintControl.height;
}
onTouch(event => {
  if (event.phase === "start" && inPlay() && !event.control && overSprint(event.x, event.y) && sprintTouchId === null) {
    sprintTouchId = event.id;
  } else if (event.id === sprintTouchId && (event.phase === "end" || event.phase === "cancel")) sprintTouchId = null;
  else if (currentMode === "party" && event.primary && !event.control && (event.phase === "start" || event.phase === "move")) {
    steerFromPixel(event.x, event.y);
  }
  updateSprint();
});
onPointerButton(event => {
  if (event.button !== 0 || primaryPointer() === "coarse") return;
  if (event.pressed) sprintPointer = inPlay() && overSprint(event.x, event.y);
  else sprintPointer = false;
  updateSprint();
});

// ------------------------------------------------------------------ boot and lifecycle
let lookKey = "";
function applyLook(): void {
  const f = frame();
  const key = f.level;
  if (key === lookKey) return;
  lookKey = key;
  render.applyLook(lookFor(levelSettings(f.level)));
}
let themeKey = "";
function applyTheme(): void {
  const th = C.themeById((currentContent && currentContent.theme) || settings.theme || "lagoon");
  const key = `${th.id}:${settings.cvdPalette}`;
  if (key === themeKey) return;
  themeKey = key;
  render.setTheme(th, settings.cvdPalette ? C.CVD_THEME_PATCH : null);
}
function applySettings(): void {
  const p = preferences();
  applyPalette(p.highContrast);
  render.setReducedMotion(p.reducedMotion);
  render.setHighContrast(p.highContrast);
  applyTheme();
}

onStart(() => {
  showCursor();
  setFixedRate(R.TICK_RATE);
  initStyles();
  platform.initPlatform();
  applySettings();
  applyLook();
  audio.start();
  loadArt();
  showTitle();
});
onPreferencesChange(() => applySettings());
platform.onSettingsChange(() => applySettings());
onSessionEnded(() => { toast(T("starhermit.signedOut")); });
onSuspend(() => {
  // backgrounding pauses the round and silences the pad
  pauseGame();
  audio.suspend();
  platform.flush();
});
onResume(() => audio.resume());
onQuit(() => platform.flush());

onFixedUpdate(() => {
  if (!inPlay() || !game) return;
  updateSprint();
  applyStickSteering();
  if (currentMode === "party") return;
  R.step(game);
  render.syncState(game, controlledPlayerId);
  afterTick();
  if (game.phase === "terminal" && !terminalShown) showResults();
});
/** The game's frame cap (host API 1.49 setTargetFps, set only on a change): 30 on the title (its
 * key art covers the dish) and on phone levels (levelIndex <= 3) under a finger, where steady
 * 33 ms frames beat 33/50 ms jitter; none otherwise. The engine sets it aside while its menus are
 * open, and the player's frame-rate limit still applies. */
let frameCap = -1;
function capFrames(): void {
  const cap = app.screen === "title" || (frame().levelIndex <= 3 && primaryPointer() === "coarse") ? 30 : 0;
  if (cap === frameCap) return;
  frameCap = cap;
  setTargetFps(cap || null);
}

let frameDt = 0;
onUpdate((dt) => {
  frameDt = dt;
  applyLook();
  capFrames();
  audio.update();
  const t = now();
  if (hintUntil && t > hintUntil) { render.setHint(null); hintUntil = 0; }
  if (app.caption && t > app.caption.until) app.caption = null;
  if (app.screen === "hud" && ui.focused()) ui.setFocus(null);
});
onRender(__l10nRender((alpha) => {
  const f = frame();
  drawScreens();
  const blend = currentMode === "party" ? Math.min(1, Math.max(0, (f.time - partyFrameAt) * 15)) : alpha;
  render.draw(game && (currentMode === "party" || !paused) ? blend : 1, frameDt, computeFocus(), f.width, f.height);
}));

// localization-runtime:menu
import { installLanguageMenu as __installLanguageMenu } from "./l10n/menu.ts";
__installLanguageMenu(false);
