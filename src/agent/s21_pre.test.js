// S21-pre (the lead, after soak 21): #711 round 1 finding 3 (buildShelter's stay: a repair never walks back to its cell
// with the pickaxe in the off hand) and #711 round 3 nit 1 (a pickaxe that breaks in the dig: the main hand's stack from
// before, swapped into the off hand, goes back into the held slot). Offline: the fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fakeWorld, SLOT } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import * as skills from './library/skills.js';
import { buildShelter } from './library/shelter.js';

const quiet = (t, lines = null) => { t.mock.method(console, 'log', (...a) => lines?.push(a.join(' '))); t.mock.method(console, 'warn', () => {}); };
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };

test('#711 finding 3: buildShelter with stay and the bot out of the site\'s cell: refused with outOfCell, no walk, nothing placed; without stay it walks as before', async (t) => {
    quiet(t);
    const site = new Vec3(0, 64, 0);
    const make = () => {
        const w = fakeWorld({ at: new Vec3(3, 64, 0), slots: { 36: ['cobblestone', 64], [SLOT.OFF_HAND]: ['stone_pickaxe', 1] }, timeOfDay: 13000 });
        useRegistry(t, w.bot);
        let walks = 0;
        const goto = w.bot.pathfinder.goto;
        w.bot.pathfinder.goto = (...a) => { walks++; return goto.apply(w.bot.pathfinder, a); };
        const getPathTo = w.bot.pathfinder.getPathTo;
        w.bot.pathfinder.getPathTo = (...a) => { walks++; return getPathTo.apply(w.bot.pathfinder, a); };
        return { w, walks: () => walks };
    };
    const a = make();
    const r = await buildShelter(a.w.bot, { site, keepSoft: true, stay: true });
    assert.equal(r.outOfCell, true, JSON.stringify(r));
    assert.equal(r.closed, false);
    assert.equal(r.placed, 0);
    assert.match(r.line, /^Not repairing the shelter at 0, 64, 0: you are at 3, 64, 0, not in its cell \(no walk back during a repair\)\.$/);
    assert.equal(a.walks(), 0, 'no pathfinder call');
    const b = make();
    const r2 = await buildShelter(b.w.bot, { site, keepSoft: true });
    assert.notEqual(r2.outOfCell, true);
    assert.ok(b.walks() > 0, 'without stay: the walk to the site, as before');
});

test('#711 round 3 nit 1: the off-hand pickaxe breaks in the dig: the club (held before, swapped into the off hand) goes back into the held slot', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1] }, quickBarSlot: 0 });
    useRegistry(t, w.bot);
    w.bot.tool.equipForBlock = async () => {};
    const dig = w.bot.dig;
    w.bot.dig = async (block, ...rest) => {
        const r = await dig.call(w.bot, block, ...rest);
        assert.equal(w.bot.heldItem?.name, 'stone_pickaxe', 'the pickaxe held for the dig');
        w.bot.inventory.slots[36] = null; // used up: the server clears the slot
        return r;
    };
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.equal(w.bot.heldItem?.name, 'spartanweaponry:club_wood', 'the club back in the main hand');
    assert.equal(w.bot.inventory.slots[SLOT.OFF_HAND] ?? null, null, 'the off hand empty (the pickaxe is gone)');
    assert.ok(lines.some(l => l === '[hands] the stone_pickaxe broke in the dig: the spartanweaponry:club_wood back in the main hand'), lines.join('\n'));
    // Not broken: the pickaxe back in the off hand, the club held, as before (no second move).
    const k = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1] } });
    __setRegistryForTest(k.bot.registry);
    k.bot.tool.equipForBlock = async () => {};
    assert.equal(await skills.breakBlockAt(k.bot, 0, 65, 0), true);
    assert.equal(k.bot.inventory.slots[SLOT.OFF_HAND]?.name, 'stone_pickaxe');
    assert.equal(k.bot.heldItem?.name, 'spartanweaponry:club_wood');
});

// #711 finding 3: every night repair of the shelter (buildShelter with site: n.site: the breach repair, the morning seal,
// the close-quarters seal) passes stay, so none walks back with the pickaxe in the off hand.
test('#711 finding 3: every buildShelter call on n.site in night_routine.js passes stay: true', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('./night_routine.js', import.meta.url), 'utf8');
    const calls = src.match(/ops\.buildShelter\(bot, \{ site: n\.site[^)]*\}\)/g) ?? [];
    assert.equal(calls.length, 3, calls.join('\n'));
    for (const c of calls) assert.match(c, /\bstay: true\b/, c);
});
