// Soak 20 (S20b, plan 5c): the death at 01:47:34 (j:2711, mid back-away) lost the club, the stone axe and both stone
// pickaxes (j:2733). Corpse Complex keeps the main hand and the off hand only, and the night's digs had taken the
// off-hand pickaxe into the inventory until the job's end. Now it goes back into the off hand right after the digs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fakeWorld, SLOT } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import * as skills from './library/skills.js';
import { takeBurrowStep } from './library/burrow.js';

const quiet = (t, lines = null) => { t.mock.method(console, 'log', (...a) => lines?.push(a.join(' '))); t.mock.method(console, 'warn', () => {}); };
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };
const offName = (w) => w.bot.inventory.slots[SLOT.OFF_HAND]?.name ?? null;

test('soak 20 (S20b, 5c): withOffHandPickaxe puts the off-hand pickaxe a dig took back into the off hand, also when the dig throws', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    const r = await skills.withOffHandPickaxe(w.bot, async () => {
        assert.equal(await skills.offHandToolBack(w.bot), true, 'the dig takes it out');
        assert.notEqual(offName(w), 'stone_pickaxe');
        return 'dug';
    });
    assert.equal(r, 'dug');
    assert.equal(offName(w), 'stone_pickaxe', 'back in the off hand');
    assert.ok(lines.some(l => /^\[hands\] the stone_pickaxe back in the off hand after the dig/.test(l)), lines.join('\n'));
    await assert.rejects(skills.withOffHandPickaxe(w.bot, async () => { await skills.offHandToolBack(w.bot); throw new Error('dig failed'); }), /dig failed/);
    assert.equal(offName(w), 'stone_pickaxe', 'also after a throw');
    // The off hand held no pickaxe (a weapon, or nothing): nothing moves.
    const c = fakeWorld({ at: new Vec3(0, 64, 0), slots: { [SLOT.OFF_HAND]: ['spartanweaponry:club_wood', 1], 10: ['stone_pickaxe', 1] } });
    __setRegistryForTest(c.bot.registry);
    await skills.withOffHandPickaxe(c.bot, () => Promise.resolve(null));
    assert.equal(offName(c), 'spartanweaponry:club_wood');
});

test('soak 20 (S20b, 5c): a burrow step down with the pickaxe in the off hand: the pickaxe is back in the off hand when the step\'s digs end', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), ground: [{ below: 64, block: 'dirt' }], slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 8] } });
    useRegistry(t, w.bot);
    const step = { kind: 'down', to: new Vec3(0, 62, 0), dig: [new Vec3(0, 63, 0), new Vec3(0, 62, 0)], seal: [new Vec3(0, 64, 0)] };
    const dug = [];
    const dig = w.bot.dig;
    w.bot.dig = async (block, ...rest) => { await skills.offHandToolBack(w.bot); dug.push(`${block.position}`); return dig.call(w.bot, block, ...rest); };
    const r = await takeBurrowStep(w.bot, step);
    assert.equal(dug.length, 2, JSON.stringify(r));
    assert.equal(offName(w), 'stone_pickaxe', `back in the off hand (${JSON.stringify(r)})`);
});

// #708 review 2: the off hand is put back only when it is empty or holds what the main hand held (offHandToolBack's swap
// with a full inventory); a shield or food put there since stays.
test('#708 review 2: a shield put into the off hand during the dig stays; the swap case (the main-hand stack in the off hand) is put back', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 24], 10: ['shield', 1] } });
    useRegistry(t, w.bot);
    await skills.withOffHandPickaxe(w.bot, async () => {
        await skills.offHandToolBack(w.bot);
        const shield = w.bot.inventory.items().find(i => i.name === 'shield');
        await w.bot.equip(shield, 'off-hand');
    });
    assert.equal(offName(w), 'shield', 'the shield stays');
    // The swap: the main-hand dirt went into the off hand, the pickaxe into the main hand; it is swapped back.
    const s = fakeWorld({ at: new Vec3(0, 64, 0), slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 24] } });
    __setRegistryForTest(s.bot.registry);
    await skills.withOffHandPickaxe(s.bot, () => {
        const pick = s.bot.inventory.slots[SLOT.OFF_HAND];
        const dirt = s.bot.inventory.slots[36];
        s.bot.inventory.slots[SLOT.OFF_HAND] = dirt; s.bot.inventory.slots[36] = pick; // what equip(off, 'hand') did with no free slot
        if (dirt) dirt.slot = SLOT.OFF_HAND;
        if (pick) pick.slot = 36;
        return Promise.resolve();
    });
    assert.equal(offName(s), 'stone_pickaxe', 'swapped back');
});

// #708 review 1, 6: the back-away's digs go through breakBlockAt (mineflayer-tool reads items() only), so its wrapper is
// a guard; here a dig that does take the off-hand pickaxe (as installDigHands may) has it back when the digs end.
test('#708 review 6 (guard): a back-away whose dig takes the off-hand pickaxe has it back in the off hand after the digs', async (t) => {
    quiet(t);
    const { backAway } = await import('./library/shelter.js');
    const w = fakeWorld({ at: new Vec3(0, 64, 0), ground: [{ below: 64, block: 'dirt' }], set: { '-1,64,0': 'dirt', '-1,65,0': 'dirt' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 8] } });
    useRegistry(t, w.bot);
    const dig = w.bot.dig;
    const dug = [];
    w.bot.dig = async (block, ...rest) => { await skills.offHandToolBack(w.bot); dug.push(`${block.position}`); return dig.call(w.bot, block, ...rest); };
    const plan = { dir: new Vec3(-1, 0, 0), to: new Vec3(-1, 64, 0), dig: [new Vec3(-1, 65, 0), new Vec3(-1, 64, 0)], seal: [new Vec3(0, 64, 0), new Vec3(0, 65, 0)] };
    await backAway(w.bot, plan);
    assert.equal(dug.length, 2, dug.join(' '));
    assert.equal(offName(w), 'stone_pickaxe');
});

// #708 round 2 review 1: the action boundary (action_manager.runAction -> hands.handsBefore) stowed the off-hand pickaxe
// at the start of every non-mode action, the burrow's and the back-away's too: at 01:47:34 both pickaxes were in the
// inventory. The night's escapes and repairs keep it in the off hand now; other actions still stow it.
test('#708 round 2 review 1, S20c-2: through the real action boundary, the night escapes and the repair keep the off-hand pickaxe; other actions stow it', async (t) => {
    quiet(t);
    const { ActionManager } = await import('./action_manager.js');
    const { REPAIR_LABEL, BACK_AWAY_LABEL, POCKET_LABEL, BURROW_LABEL } = await import('./library/night.js');
    const { KEEP_OFF_HAND } = await import('./library/hands.js');
    assert.deepEqual([...KEEP_OFF_HAND].sort(), [REPAIR_LABEL, BACK_AWAY_LABEL, BURROW_LABEL, POCKET_LABEL].sort());
    const atStart = async (label) => {
        const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 24] } });
        __setRegistryForTest(w.bot.registry);
        const agent = { bot: w.bot, clearBotLogs() {}, cleanKill() {} };
        const manager = new ActionManager(agent);
        let seen = null;
        await manager.runAction(label, () => { seen = offName(w); return Promise.resolve(); }, { timeout: 0 });
        return seen;
    };
    t.after(() => __setRegistryForTest(null));
    for (const label of [REPAIR_LABEL, BURROW_LABEL, BACK_AWAY_LABEL, POCKET_LABEL]) assert.equal(await atStart(label), 'stone_pickaxe', `${label}: kept in the off hand`);
    assert.equal(await atStart('action:collectBlocks'), null, 'another action: stowed for the tool choosers, as before');
});

// #708 round 3 review 1 (the lead): the repair's breaks through breakBlockAt (whose tool choice reads items() only) clear
// cobblestone with a pickaxe that was only in the off hand (round 3: by the stow; S20c-2: breakBlockAt's fallback).
test('#708 round 3 review 1: clearSpace on cobblestone through the repair action, the pickaxe only in the off hand: broken', async (t) => {
    quiet(t);
    const { ActionManager } = await import('./action_manager.js');
    const { REPAIR_LABEL } = await import('./library/night.js');
    const { clearSpace } = await import('./library/shelter.js');
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 24] } });
    useRegistry(t, w.bot);
    const manager = new ActionManager({ bot: w.bot, clearBotLogs() {}, cleanKill() {} });
    let ok = null;
    await manager.runAction(REPAIR_LABEL, async () => { ok = await clearSpace(w.bot, new Vec3(0, 65, 0)); }, { timeout: 0 });
    assert.equal(ok, true);
    assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).name, 'air');
});

// #708 round 3 review 3: through the action boundary and a real burrow step, a death right after the step's digs finds
// the pickaxe in the off hand (what Corpse Complex keeps).
test('#708 round 3 review 3: through ActionManager and takeBurrowStep, the off hand holds the pickaxe right after the digs (a death there keeps it)', async (t) => {
    quiet(t);
    const { ActionManager } = await import('./action_manager.js');
    const { BURROW_LABEL } = await import('./library/night.js');
    const w = fakeWorld({ at: new Vec3(0, 64, 0), ground: [{ below: 64, block: 'dirt' }], slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 8] } });
    useRegistry(t, w.bot);
    const dig = w.bot.dig;
    let tookIt = 0;
    w.bot.dig = async (block, ...rest) => { if (await skills.offHandToolBack(w.bot)) tookIt++; return dig.call(w.bot, block, ...rest); };
    const manager = new ActionManager({ bot: w.bot, clearBotLogs() {}, cleanKill() {} });
    const step = { kind: 'down', to: new Vec3(0, 62, 0), dig: [new Vec3(0, 63, 0), new Vec3(0, 62, 0)], seal: [new Vec3(0, 64, 0)] };
    let atDeath = null;
    await manager.runAction(BURROW_LABEL, async () => {
        await takeBurrowStep(w.bot, step);
        atDeath = offName(w); // a death here: before handsAfter's re-arm
    }, { timeout: 0 });
    assert.ok(tookIt >= 1, 'a dig took it');
    assert.equal(atDeath, 'stone_pickaxe');
});

// S20c-2 (#708 round 3 review 1 (b)): breakBlockAt takes an off-hand pickaxe itself for a block nothing in items() can
// harvest and puts it back right after the dig, so the repair keeps it in the off hand (a death mid repair keeps it).
test('S20c-2: a repair breaks cobblestone with the pickaxe only in the off hand, and the off hand holds it right after the break (a death there keeps it)', async (t) => {
    const lines = [];
    quiet(t, lines);
    const { ActionManager } = await import('./action_manager.js');
    const { REPAIR_LABEL } = await import('./library/night.js');
    const { clearSpace } = await import('./library/shelter.js');
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 24] } });
    useRegistry(t, w.bot);
    const manager = new ActionManager({ bot: w.bot, clearBotLogs() {}, cleanKill() {} });
    let ok = null, atStart = null, atDeath = null;
    await manager.runAction(REPAIR_LABEL, async () => {
        atStart = offName(w);
        ok = await clearSpace(w.bot, new Vec3(0, 65, 0));
        atDeath = offName(w); // a death here: before handsAfter's re-arm
    }, { timeout: 0 });
    assert.equal(atStart, 'stone_pickaxe', 'kept at the boundary');
    assert.equal(ok, true);
    assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).name, 'air');
    assert.equal(atDeath, 'stone_pickaxe');
    assert.ok(lines.some(l => /^\[hands\] the stone_pickaxe from the off hand to break cobblestone/.test(l)), lines.join('\n'));
});

test('S20c-2: breakBlockAt\'s fallback: a full inventory swaps the pickaxe in and back; a block the hand can break and a block no tool held can break take nothing', async (t) => {
    quiet(t);
    // A full inventory: the pickaxe swapped into the main hand (the dirt to the off hand), and back after the dig.
    const full = {};
    for (let s = 9; s <= 44; s++) full[s] = ['dirt', 64];
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { ...full, [SLOT.OFF_HAND]: ['stone_pickaxe', 1] } });
    useRegistry(t, w.bot);
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).name, 'air');
    assert.equal(offName(w), 'stone_pickaxe', 'swapped back');
    // Dirt: the hand breaks it; the pickaxe stays in the off hand, untouched.
    const d = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'dirt' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 4] } });
    __setRegistryForTest(d.bot.registry);
    let equips = 0;
    const equip = d.bot.equip;
    d.bot.equip = (...a) => { equips++; return equip.apply(d.bot, a); };
    assert.equal(await skills.breakBlockAt(d.bot, 0, 65, 0), true);
    assert.equal(offName(d), 'stone_pickaxe');
    assert.equal(equips, 0, 'no click for dirt');
    // No pickaxe anywhere: cobblestone stays, as before.
    const n = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['shield', 1], 36: ['dirt', 4] } });
    __setRegistryForTest(n.bot.registry);
    assert.equal(await skills.breakBlockAt(n.bot, 0, 65, 0), false);
    assert.equal(n.bot.blockAt(new Vec3(0, 65, 0)).name, 'cobblestone');
    assert.equal(offName(n), 'shield');
});

// #711 review 1, 2 (the lead: in this PR; UB rock is most of the stone the bot meets): the fallback decides by the pack's
// dig rule (bot.digTime), not vanilla canHarvest: forge-bridge leaves harvestTools unset for modded blocks, so on
// undergroundbiomes rock the fallback was skipped and the bot.dig wrapper took the pickaxe and never put it back; and a
// modded pickaxe (rotn-data toolClasses only) is no vanilla harvest tool for cobble. Review 4: straight into the hand.
test('#711 review 1: breakBlockAt on Underground Biomes rock with the pickaxe only in the off hand: broken, the pickaxe back in the off hand; taken straight from slot 45', async (t) => {
    const lines = [];
    quiet(t, lines);
    for (const rock of ['undergroundbiomes:igneous_stone', 'undergroundbiomes:igneous_cobble']) {
        const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': rock }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 24] } });
        useRegistry(t, w.bot);
        const moves = [];
        const move = w.bot.moveSlotItem;
        w.bot.moveSlotItem = (from, to) => { moves.push([from, to]); return move.call(w.bot, from, to); };
        assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).canHarvest(null), true, `${rock}: vanilla canHarvest says yes by hand (no harvestTools)`);
        assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true, rock);
        assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).name, 'air');
        assert.equal(offName(w), 'stone_pickaxe', `${rock}: back in the off hand`);
        assert.deepEqual(moves[0], [SLOT.OFF_HAND, 36], `${rock}: straight from the off hand into the held slot (review 4, round 2 review 1)`);
    }
    assert.ok(lines.some(l => /^\[hands\] the stone_pickaxe from the off hand to break undergroundbiomes:igneous_stone/.test(l)), lines.join('\n'));
});

test('#711 review 1: a repair clears Underground Biomes rock with the pickaxe only in the off hand, and the off hand holds it right after (a death there keeps it)', async (t) => {
    quiet(t);
    const { ActionManager } = await import('./action_manager.js');
    const { REPAIR_LABEL } = await import('./library/night.js');
    const { clearSpace } = await import('./library/shelter.js');
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'undergroundbiomes:igneous_cobble' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 24] } });
    useRegistry(t, w.bot);
    const manager = new ActionManager({ bot: w.bot, clearBotLogs() {}, cleanKill() {} });
    let ok = null, atDeath = null;
    await manager.runAction(REPAIR_LABEL, async () => { ok = await clearSpace(w.bot, new Vec3(0, 65, 0)); atDeath = offName(w); }, { timeout: 0 });
    assert.equal(ok, true);
    assert.equal(atDeath, 'stone_pickaxe');
});

test('#711 review 2: a modded pickaxe (pyrotech:flint_pickaxe) only in the off hand breaks vanilla cobblestone and goes back; with no pickaxe UB rock stays', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['pyrotech:flint_pickaxe', 1], 36: ['dirt', 24] } });
    useRegistry(t, w.bot);
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).name, 'air');
    assert.equal(offName(w), 'pyrotech:flint_pickaxe');
    const n = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'undergroundbiomes:igneous_stone' }, slots: { [SLOT.OFF_HAND]: ['shield', 1], 36: ['dirt', 24] } });
    __setRegistryForTest(n.bot.registry);
    let refused = null;
    try { refused = await skills.breakBlockAt(n.bot, 0, 65, 0); } catch { refused = 'threw'; }
    assert.notEqual(refused, true);
    assert.equal(n.bot.blockAt(new Vec3(0, 65, 0)).name, 'undergroundbiomes:igneous_stone');
    assert.equal(offName(n), 'shield');
});

// #711 round 2 review 1 (blocking): bot.equip(off, 'hand') put the pickaxe into mineflayer's rotating hotbar slot with a full
// hotbar (another stack went to the off hand: no put-back) or an empty one (the held slot moved). Now swapped with the held
// slot itself: after the dig the held slot and its stack are as before, and the pickaxe is back in the off hand.
test('#711 round 2 review 1: a full hotbar of distinct items, held slot 3 (oak log): the off hand holds the pickaxe and slot 3 the log after the dig; with an empty hotbar slot the held slot does not move', async (t) => {
    quiet(t);
    const hotbar = ['spartanweaponry:club_wood', 'dirt', 'stick', 'log', 'bread', 'torch', 'planks', 'flint', 'string'];
    const slots = { [SLOT.OFF_HAND]: ['stone_pickaxe', 1] };
    hotbar.forEach((name, i) => { slots[36 + i] = [name, 1]; });
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots, quickBarSlot: 3 });
    useRegistry(t, w.bot);
    w.bot.tool.equipForBlock = async () => {}; // keep the log held (the reviewer's case: no tool in items() for it)
    assert.equal(w.bot.heldItem?.name, 'log');
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).name, 'air');
    assert.equal(offName(w), 'stone_pickaxe', 'the pickaxe back in the off hand');
    assert.equal(w.bot.quickBarSlot, 3, 'the held slot did not move');
    assert.equal(w.bot.heldItem?.name, 'log', 'the log held again');
    hotbar.forEach((name, i) => assert.equal(w.bot.inventory.slots[36 + i]?.name, name, `hotbar ${i}`));
    // An empty hotbar slot: the held slot stays (nit 2: equip moved it from 0 to the empty one).
    const e = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1] } });
    __setRegistryForTest(e.bot.registry);
    e.bot.tool.equipForBlock = async () => {};
    assert.equal(await skills.breakBlockAt(e.bot, 0, 65, 0), true);
    assert.equal(offName(e), 'stone_pickaxe');
    assert.equal(e.bot.quickBarSlot, 0);
    assert.equal(e.bot.heldItem?.name, 'spartanweaponry:club_wood', 'the club held again');
});

// #711 round 2 nit 3: decided by the dig rule alone: a modded pickaxe equipForBlock already chose (vanilla canHarvest says
// no for it on cobble) digs as it is; the off-hand pickaxe is not swapped in for nothing.
test('#711 round 2 nit 3: a held pyrotech:flint_pickaxe breaks cobblestone with no swap; the off-hand pickaxe stays', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['pyrotech:flint_pickaxe', 1] } });
    useRegistry(t, w.bot);
    assert.equal(w.bot.blockAt(new Vec3(0, 65, 0)).canHarvest(w.bot.heldItem.type), false, 'vanilla canHarvest: no');
    const moves = [];
    const move = w.bot.moveSlotItem;
    w.bot.moveSlotItem = (from, to) => { moves.push([from, to]); return move.call(w.bot, from, to); };
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.deepEqual(moves, [], 'no swap');
    assert.equal(offName(w), 'stone_pickaxe');
});
