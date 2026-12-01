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

// #713 review 1: the held slot refilled by the dig's drop (the pickaxe broke, the cobblestone went into the held slot): no
// move (the club stays in the off hand; handsAfter re-arms).
test('#713 review 1: the pickaxe broke and the dig\'s drop refilled the held slot: nothing is moved', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    w.bot.tool.equipForBlock = async () => {};
    const dig = w.bot.dig;
    w.bot.dig = async (block, ...rest) => { const r = await dig.call(w.bot, block, ...rest); w.bot.inventory.slots[36] = w.stack('cobblestone', 1, 0, 36); return r; };
    const moves = [];
    const move = w.bot.moveSlotItem;
    w.bot.moveSlotItem = (from, to) => { moves.push([from, to]); return move.call(w.bot, from, to); };
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.deepEqual(moves, [[SLOT.OFF_HAND, 36]], 'only the swap in for the dig');
    assert.equal(w.bot.heldItem?.name, 'cobblestone');
    assert.equal(w.bot.inventory.slots[SLOT.OFF_HAND]?.name, 'spartanweaponry:club_wood');
});

// #713 review 2: a spare pickaxe of the same name: it goes to the off hand (the club to the spare's old slot), then the club
// back into the empty held slot.
test('#713 review 2: the pickaxe broke and a spare of the same name is carried: the spare in the off hand, the club held again', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1], 20: ['stone_pickaxe', 1] } });
    useRegistry(t, w.bot);
    w.bot.tool.equipForBlock = async () => {};
    const dig = w.bot.dig;
    w.bot.dig = async (block, ...rest) => { const r = await dig.call(w.bot, block, ...rest); w.bot.inventory.slots[36] = null; return r; };
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.equal(w.bot.inventory.slots[SLOT.OFF_HAND]?.name, 'stone_pickaxe', 'the spare in the off hand');
    assert.equal(w.bot.heldItem?.name, 'spartanweaponry:club_wood', 'the club held again');
    assert.equal(w.bot.inventory.slots[20] ?? null, null);
    assert.ok(lines.includes('[hands] the stone_pickaxe broke in the dig: the spartanweaponry:club_wood back in the main hand'), lines.join('\n'));
});

// #713 review 3: the stay check comes right after the plan: an out-of-cell bot with no blocks gets outOfCell (not a shortage
// refusal, which the night routine would read as a stall), and nothing is crafted first.
test('#713 review 3: out of the cell with no blocks and no pickaxe: outOfCell before any craft or shortage refusal', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(3, 64, 0), slots: { 36: ['stick', 1] }, timeOfDay: 13000 });
    useRegistry(t, w.bot);
    const crafts = [];
    const r = await buildShelter(w.bot, { site: new Vec3(0, 64, 0), keepSoft: true, stay: true, craft: (...a) => { crafts.push(a); return Promise.resolve(false); } });
    assert.equal(r.outOfCell, true, JSON.stringify(r));
    assert.deepEqual(crafts, []);
});

// #713 review 4: buildShelter sets stay itself when the running action keeps the pickaxe in the off hand (action_manager's
// bot.rotnActionLabel in hands.KEEP_OFF_HAND), whoever called it; under another label it walks as before.
test('#713 review 4: through ActionManager, a repair label makes buildShelter stay with no stay option; another label walks', async (t) => {
    quiet(t);
    const { ActionManager } = await import('./action_manager.js');
    const { REPAIR_LABEL } = await import('./library/night.js');
    const run = async (label) => {
        const w = fakeWorld({ at: new Vec3(3, 64, 0), slots: { 36: ['cobblestone', 64], 37: ['stone_pickaxe', 1] }, timeOfDay: 13000 });
        __setRegistryForTest(w.bot.registry);
        let walks = 0;
        const getPathTo = w.bot.pathfinder.getPathTo;
        w.bot.pathfinder.getPathTo = (...a) => { walks++; return getPathTo.apply(w.bot.pathfinder, a); };
        const manager = new ActionManager({ bot: w.bot, clearBotLogs() {}, cleanKill() {} });
        let r = null;
        await manager.runAction(label, async () => { r = await buildShelter(w.bot, { site: new Vec3(0, 64, 0), keepSoft: true }); }, { timeout: 0 });
        return { r, walks, after: w.bot.rotnActionLabel };
    };
    t.after(() => __setRegistryForTest(null));
    const repair = await run(REPAIR_LABEL);
    assert.equal(repair.r?.outOfCell, true, JSON.stringify(repair.r));
    assert.equal(repair.walks, 0);
    assert.equal(repair.after, null, 'the label cleared after the action');
    const other = await run('action:buildShelter');
    assert.notEqual(other.r?.outOfCell, true);
    assert.ok(other.walks > 0, 'another label: the walk as before');
});

// #713 round 2 review 1 (blocking): the free-slot path (the burrow's and the bot.dig wrapper's: offHandToolBack stows the
// pickaxe to a free slot, equip moves the held slot to it, the put-back empties that slot) with the pickaxe intact: the club
// back in the main hand with a neutral line, never "broke".
test('#713 round 2: the free-slot stow path, the pickaxe not broken: back in the off hand, the club held, no "broke" line', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    await skills.withOffHandPickaxe(w.bot, async () => {
        assert.equal(await skills.offHandToolBack(w.bot), true);
        const pick = w.bot.inventory.items().find(i => i.name === 'stone_pickaxe');
        assert.ok(pick && pick.slot !== SLOT.OFF_HAND, 'stowed to a free slot');
        await w.bot.equip(pick, 'hand');
        assert.equal(w.bot.heldItem?.name, 'stone_pickaxe');
        assert.notEqual(w.bot.quickBarSlot, 0, 'the held slot moved to the pickaxe');
        await w.bot.dig(w.bot.blockAt(new Vec3(0, 65, 0)), true);
    });
    assert.equal(w.bot.inventory.slots[SLOT.OFF_HAND]?.name, 'stone_pickaxe');
    assert.equal(w.bot.heldItem?.name, 'spartanweaponry:club_wood', 'the club held again');
    assert.ok(!lines.some(l => /broke in the dig/.test(l)), lines.join('\n'));
    assert.ok(lines.includes('[hands] the spartanweaponry:club_wood back in the main hand after the dig'), lines.join('\n'));
});
