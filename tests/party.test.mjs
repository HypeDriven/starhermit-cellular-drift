import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../score-script.js', import.meta.url), 'utf8');

function script() {
  const world = vm.createContext({ Date: undefined });
  vm.runInContext(source, world);
  return world.game;
}

function party(authority) {
  const room = { roomId: 'room', metadata: { kind: 'cellular-party' }, roster: [
    { userId: 'alpha', team: 0, slot: 0 }, { userId: 'beta', team: 0, slot: 1 },
  ] };
  const players = [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }];
  const session = { sessionId: 'dish', now: 10000, random: 0.4, room, players };
  const started = authority.createSession(session);
  assert.equal(started.ok, true);
  let state = started.sessionState;
  return {
    state: () => state,
    send(from, cmd) {
      const result = authority.onPlayerMessage({ ...session, sessionState: state, message: { from, data: cmd } });
      state = result.sessionState ?? state;
      return result;
    },
    tick(now, inputs = [], presence = {}) {
      const result = authority.onTick({ ...session, now, sessionState: state, inputs, presence });
      state = result.sessionState ?? state;
      return result;
    },
  };
}

test('Party waits for two authenticated players, then accepts independent realtime steering on one dish', () => {
  const match = party(script());
  const hostile = match.send('stranger', { type: 'sync' });
  assert.equal(hostile.ok, false);
  const first = match.send('alpha', { type: 'sync' });
  assert.equal(first.broadcast[0].data.waiting, true);
  assert.equal(first.broadcast[0].to[0], 'alpha');
  match.tick(10900);
  assert.equal(match.state().arena.tick, 0);
  const second = match.send('beta', { type: 'sync' });
  assert.equal(second.broadcast[0].to, 'all');
  assert.equal(second.broadcast[0].data.waiting, false);
  assert.equal(second.broadcast[0].data.seats[1].id, 'p1');
  const a = match.state().arena.cells.find(cell => cell.playerId === 'p0');
  const b = match.state().arena.cells.find(cell => cell.playerId === 'p1');
  const before = [a.x, a.y, b.x, b.y];
  match.tick(11000, [
    { from: 'alpha', data: { x: a.x + 220, y: a.y } },
    { from: 'beta', data: { x: b.x, y: b.y - 220 } },
  ]);
  assert.ok(a.x > before[0]);
  assert.ok(Math.abs(a.y - before[1]) < 0.25);
  assert.ok(Math.abs(b.x - before[2]) < 0.25);
  assert.ok(b.y < before[3]);
});

test('A teammate is never prey and contributions from both players win jointly', () => {
  const match = party(script());
  match.send('alpha', { type: 'sync' });
  match.send('beta', { type: 'sync' });
  const arena = match.state().arena;
  const [a, b] = arena.cells;
  a.mass = 80;
  b.mass = 12;
  b.x = a.x;
  b.y = a.y;
  const shared = match.tick(11000);
  assert.equal(shared.broadcast[0].data.state.players[1].alive, true);
  assert.equal(arena.stats.p0.rivalCells, 0);
  arena.stats.p0.motes = 20;
  arena.stats.p1.motes = 16;
  arena.stats.p0.rivalCells = 1;
  arena.stats.p1.rivalCells = 1;
  const won = match.tick(11100);
  assert.equal(won.result.reason, 'party-win');
  assert.equal(won.broadcast[0].data.state.phase, 'terminal');
  assert.equal(won.scores, undefined);
});

test('A departing teammate leaves the other cell in the dish', () => {
  const match = party(script());
  match.send('alpha', { type: 'sync' });
  match.send('beta', { type: 'sync' });
  const update = match.send('alpha', { type: 'leave' });
  assert.equal(update.broadcast[0].data.state.players[0].alive, false);
  assert.equal(update.broadcast[0].data.state.players[1].alive, true);
  assert.equal(update.result, undefined);
  const lost = match.tick(11200, [], { beta: { online: false, left: true } });
  assert.equal(lost.result.reason, 'party-lost');
});

test('Rivals remain available as team targets even when one is much bigger', () => {
  const match = party(script());
  match.send('alpha', { type: 'sync' });
  match.send('beta', { type: 'sync' });
  const arena = match.state().arena;
  const [a, b] = arena.cells.slice(2);
  a.mass = 90;
  b.mass = 12;
  b.x = a.x;
  b.y = a.y;
  match.tick(11000);
  assert.equal(arena.players[3].alive, true);
  assert.equal(arena.stats.p2.rivalCells, 0);
});

test('Solo score submissions still use the original high score contract', () => {
  const authority = script();
  const context = { sessionId: 'practice', now: 10000, players: [{ id: 'alpha', name: 'Alpha' }] };
  const started = authority.createSession(context);
  const posted = authority.onPlayerMessage({ ...context, sessionState: started.sessionState,
    message: { from: 'alpha', data: { type: 'result', scores: { 'high-score': 800 } } } });
  assert.equal(posted.scores['high-score'].alpha, 800);
  assert.equal(posted.result.reason, 'result');
});
