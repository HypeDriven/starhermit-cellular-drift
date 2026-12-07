import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const host = vm.createContext({});
for (const file of ['rng.js', 'rules.js']) {
  vm.runInContext(readFileSync(new URL('../js/' + file, import.meta.url), 'utf8'), host);
}
const R = host.CDRules;

function arena(opts = {}) {
  return R.createGame({ seed: 'hazards', arenaRadius: 240, moteCap: 0, moteRespawnPerTick: 0, ...opts });
}

function park(state, id, x, y) {
  const cell = R.cellsOf(state, id)[0];
  const player = R.playerById(state, id);
  Object.assign(cell, { x, y, vx: 0, vy: 0, ix: 0, iy: 0 });
  Object.assign(player, { target: { x, y }, aiThinkAt: R.MAX_TICKS });
  return cell;
}

test('the safe circle starts at the rim, contracts, and drains only outside', () => {
  const state = arena({ safeCircle: { delayTicks: 2, shrinkTicks: 4, minRadius: 80, damagePerTick: 4 } });
  const cell = park(state, 'p0', 150, 0);
  for (let i = 0; i < 4; i++) R.step(state);
  assert.equal(state.arena.safeRadius, 160);
  assert.equal(cell.mass, 20);
  R.step(state);
  assert.equal(state.arena.safeRadius, 120);
  assert.equal(cell.mass, 16);
  park(state, 'p0', 45, 0);
  R.step(state);
  assert.equal(state.arena.safeRadius, 80);
  assert.equal(cell.mass, 16);
  park(state, 'p0', 120, 0);
  for (let i = 0; i < 4; i++) R.step(state);
  assert.equal(state.arena.safeRadius, 80);
  assert.equal(state.terminalReason, 'eliminated');
  assert.equal(state.players[0].eliminatedBy, 'pressure');
  assert.equal(state.motes.length, 0);
});

test('the final collapse closes the center and stops nutrient replenishment', () => {
  const state = arena({ moteCap: 4, moteRespawnPerTick: 1,
    safeCircle: { delayTicks: 1, shrinkTicks: 1, minRadius: 40, holdTicks: 2, collapseTicks: 2, damagePerTick: 5 } });
  const cell = park(state, 'p0', 0, 0);
  for (let i = 0; i < 4; i++) R.step(state);
  assert.equal(state.arena.safeRadius, 40);
  R.step(state);
  assert.equal(state.arena.safeRadius, 20);
  state.motes.length = 0;
  const preCloseMass = cell.mass;
  R.step(state);
  assert.equal(state.arena.safeRadius, 0);
  assert.equal(cell.mass, preCloseMass - 5);
  assert.equal(state.motes.length, 0);
  for (let i = 0; i < 8; i++) R.step(state);
  assert.equal(state.phase, 'terminal');
  assert.equal(state.players[0].eliminatedBy, 'pressure');
});

test('driving into fatal glass destroys a cell without food even beside a barb', () => {
  const config = { fatalGlass: true, popFood: true };
  const state = arena(config);
  park(state, 'p0', 211, 0).mass = 65;
  assert.ok(R.applyCommand(state, 'p0', { type: 'setTarget', x: 400, y: 0 }).ok);
  while (state.cells[0].x < 225) R.step(state);
  state.barbs.push({ id: state.nextEntityId++, x: 240, y: 0, radius: 8 });
  // Position the moving membrane just clear of the rim, with a large enough
  // velocity to reach the glass and the barb in the same simulation step.
  state.cells[0].x = 229;
  state.cells[0].vx = 8;
  R.step(state);
  assert.equal(state.players[0].eliminatedBy, 'glass');
  assert.equal(state.cells.length, 0);
  assert.equal(state.motes.length, 0);
  assert.equal(state.stats.p0.barbBursts, 0);
  assert.equal(R.deserialize(R.serialize(state)).players[0].eliminatedBy, 'glass');

  const legacy = arena();
  park(legacy, 'p0', 229, 0).mass = 65;
  R.applyCommand(legacy, 'p0', { type: 'setTarget', x: 400, y: 0 });
  for (let i = 0; i < 20; i++) R.step(legacy);
  assert.equal(legacy.players[0].alive, true);
  assert.equal(legacy.arena.safeRadius, undefined);
});

test('popping on a barb converts mass into shared nutrient crumbs', () => {
  const state = arena({ popFood: true, rivals: [{ name: 'Rival' }] });
  park(state, 'p0', -110, 0);
  park(state, 'p1', 0, 0).mass = 60;
  state.barbs.push({ id: state.nextEntityId++, x: 0, y: 0, radius: 8 });
  R.step(state);
  assert.equal(state.cells.length, 1);
  assert.equal(state.players[1].eliminatedBy, 'barb');
  assert.equal(state.stats.p1.barbBursts, 1);
  assert.ok(state.motes.length > 1);
  assert.ok(state.motes.every(mote => mote.kind === 'pop'));
  assert.equal(state.motes.reduce((mass, mote) => mass + mote.mass, 0), 60);

  const restored = R.deserialize(R.serialize(state));
  assert.equal(R.stateHash(restored), R.stateHash(state));
  assert.equal(restored.motes.length, state.motes.length);

  // Use a third contestant so the round stays active after the pop.
  const open = arena({ popFood: true, rivals: [{ name: 'Rival' }, { name: 'Guest' }] });
  park(open, 'p0', -110, 0);
  park(open, 'p1', 0, 0).mass = 60;
  park(open, 'p2', 125, 0);
  open.barbs.push({ id: open.nextEntityId++, x: 0, y: 0, radius: 8 });
  R.step(open);
  const bite = open.motes[0];
  park(open, 'p2', bite.x, bite.y);
  R.step(open);
  assert.ok(R.playerMass(open, 'p2') > 20);
  assert.ok(open.stats.p2.motes > 0);
});

test('elimination ignores the old clock and counts split cells as one owner', () => {
  const state = arena({ elimination: true, durationTicks: 1, rivals: [{ name: 'One' }, { name: 'Two' }] });
  park(state, 'p0', -100, 0);
  park(state, 'p1', 50, 0).mass = 40;
  park(state, 'p2', 125, 0);
  R.step(state);
  assert.equal(state.phase, 'active');
  state.tick = R.MAX_TICKS - 1;
  R.eliminate(state, 'p0');
  R.step(state);
  assert.equal(state.phase, 'active');
  assert.ok(R.applyCommand(state, 'p1', { type: 'split' }).ok);
  R.step(state);
  assert.equal(R.cellsOf(state, 'p1').length, 2);
  R.eliminate(state, 'p2');
  R.step(state);
  assert.equal(state.phase, 'terminal');
  assert.equal(state.terminalReason, 'last-cell');
  assert.equal(state.winnerId, 'p1');
  assert.ok(R.objectiveMet(state, 'p1'));
  assert.ok(!R.objectiveMet(state, 'p0'));
});

test('simultaneous fatal contact produces a draw', () => {
  const state = arena({ elimination: true, fatalGlass: true, rivals: [{ name: 'One' }] });
  park(state, 'p0', 239, 0);
  park(state, 'p1', -239, 0);
  R.step(state);
  assert.equal(state.terminalReason, 'draw');
  assert.equal(state.winnerId, null);
});
