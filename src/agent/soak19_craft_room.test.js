// Soak 19 B (/home/rv/s19-plan-skills.md B, the lead's answers 3 and 4): a craft whose result would be thrown on the
// ground is not made. 15:28:24-25, 15:28:41-42 and 15:42:08-09 (rotn-v0.1.25, night 3): the night routine crafted dirt
// from piles with the inventory full (shelter.craftMore -> craftRecipe), and 13 dirt were thrown ("craft result dirt x1:
// thrown on the ground ... no inventory slot had room", #682). #688 guarded only the cobblestone path. Now craftRecipe,
// for every caller: a merge of two part stacks frees a slot (one [inventory] line), else one craft that must empty an
// ingredient's stack, else none (code no-room; no junk is tossed). Also #688's queued nits. Offline: the fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeWorld } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import './agent.js'; // the real import order (commands/index.js first)
import { executeCommand } from './commands/index.js';
import { emptyFacts, looksFailed } from './memory_facts.js';
import { craftEmptiesStack, mergePair, freeSlotByMerge, makeCraftRoom } from './library/craft_room.js';
import { craftMore } from './library/shelter.js';
import * as skills from './library/skills.js';

const PILE = 'betterwithmods:dirt_pile';
const quiet = (t, lines = []) => { t.mock.method(console, 'log', (...a) => lines.push(a.join(' '))); t.mock.method(console, 'warn', () => {}); return lines; };
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };

/** Slots 9-44 full: these stacks first, then distinct single items (never dirt, a pile, a rock or a bow: no merge, no room). */
function fullInventory(first) {
    const slots = {};
    let i = 9;
    for (const s of first) slots[i++] = s;
    const junk = ['sand', 'gravel', 'cobblestone', 'stick', 'planks', 'log', 'wool', 'string', 'bone', 'feather', 'flint', 'clay_ball', 'brick', 'paper', 'book', 'arrow', 'coal', 'leather', 'apple', 'bread', 'wheat', 'wheat_seeds', 'sugar', 'egg', 'snowball', 'reeds', 'cactus', 'glass', 'stone', 'sapling', 'torch', 'ladder', 'fence', 'gold_nugget', 'iron_ingot', 'gold_ingot', 'diamond'];
    for (const n of junk) { if (i > 44) break; slots[i++] = [n, 1]; }
    return slots;
}

/**
 * The 2x2 grid's recipe of `result` from `per` of `input` (mineflayer's Recipe shape for recipeIngredients), and a
 * bot.craft that crafts `count` one at a time as mineflayer's putAway does: the inputs from the first stacks, the
 * result onto a stack of it with room, else into a free slot, else thrown (#682's craftResultDropped).
 */
function withRecipe(w, { result, input, per, resultMeta = 0 }) {
    const reg = w.bot.registry;
    const out = reg.ensureItem(result), inp = reg.ensureItem(input);
    const recipe = { result: { id: out.id, metadata: resultMeta, count: 1 }, inShape: null, ingredients: [{ id: inp.id, metadata: 0, count: -per }], delta: [{ id: inp.id, metadata: 0, count: -per }, { id: out.id, metadata: resultMeta, count: 1 }], requiresTable: false };
    w.bot.recipesFor = (id) => (id === out.id ? [recipe] : []);
    w.bot.armorManager ??= { equipAll() {} }; // craftRecipe's last step (upstream)
    const calls = [], dropped = [];
    w.bot.on('craftResultDropped', (ev) => dropped.push(ev));
    w.bot.craft = (r, count = 1) => Promise.resolve().then(() => {
        calls.push(count);
        const slots = w.bot.inventory.slots;
        for (let k = 0; k < count; k++) {
            let need = per;
            for (let i = 9; i <= 44 && need > 0; i++) {
                const s = slots[i];
                if (s && s.type === inp.id) { const take = Math.min(need, s.count); s.count -= take; need -= take; if (s.count === 0) slots[i] = null; }
            }
            const stack = slots.slice(9, 45).find(s => s && s.type === out.id && (s.metadata ?? 0) === resultMeta && s.count < (out.stackSize ?? 64));
            if (stack) { stack.count += 1; continue; }
            const free = slots.findIndex((s, i) => i >= 9 && i <= 44 && !s);
            if (free >= 0) { w.give(result, 1, resultMeta); continue; }
            w.bot.emit('craftResultDropped', { windowId: 0, windowType: 'minecraft:inventory', name: result, metadata: resultMeta, count: 1, thrown: 1, position: w.bot.entity.position.floored() });
        }
    });
    return { calls, dropped };
}

const count = (w, name) => w.bot.inventory.items().filter(s => s.name === name).reduce((n, s) => n + s.count, 0);

test('soak 19 B replay 15:28:24-25: the night routine\'s dirt from 70 piles in one stack, the inventory full: no craft, nothing thrown; the journal says why; no-room', async (t) => {
    const lines = quiet(t);
    const w = fakeWorld({ slots: fullInventory([[PILE, 70]]) });
    useRegistry(t, w.bot);
    const { calls, dropped } = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    await craftMore(w.bot, 'dirt', 5, skills.craftRecipe);
    assert.deepEqual(calls, [], 'bot.craft never called');
    assert.deepEqual(dropped, [], 'no craftResultDropped (was 5 dirt thrown)');
    assert.equal(count(w, PILE), 70, 'the piles kept');
    assert.equal(w.bot.rotnFail?.code, 'no-room');
    assert.match(w.bot.rotnFail.why, /^Could not craft dirt(:0)?: your inventory is full \(no free slot, no dirt(:0)? stack with room\), and no stack would empty, so the result would be thrown on the ground: free a slot first \(!discard something you do not need\), then craft again\.$/, w.bot.rotnFail.why);
    assert.equal(lines.filter(l => /^\[shelter\] inventory full: not crafting 5 dirt(:0)? from piles \(it would be thrown on the ground\); building with the blocks held$/.test(l)).length, 1, lines.join('\n'));
    assert.equal(looksFailed(w.bot.rotnFail.why), true);
});

test('soak 19 B: two part stacks of one item that fit in one are merged (one [inventory] line), a slot is free, and the dirt is crafted: none thrown', async (t) => {
    const lines = quiet(t);
    const w = fakeWorld({ slots: fullInventory([[PILE, 70], ['pyrotech_compat:rock_igneous', 20], ['pyrotech_compat:rock_igneous', 10]]) });
    useRegistry(t, w.bot);
    const { calls, dropped } = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    await craftMore(w.bot, 'dirt', 5, skills.craftRecipe);
    assert.deepEqual(calls, [5]);
    assert.deepEqual(dropped, []);
    assert.equal(count(w, 'dirt'), 5);
    assert.equal(count(w, 'pyrotech_compat:rock_igneous'), 30, 'the rocks all kept, in one stack');
    assert.equal(w.bot.inventory.items().filter(s => s.name === 'pyrotech_compat:rock_igneous').length, 1);
    assert.deepEqual(lines.filter(l => l.startsWith('[inventory] full: ')), ['[inventory] full: merged 10 pyrotech_compat:rock_igneous from slot 11 onto the 20 in slot 10: a slot is free']);
});

test('soak 19 B: the merge pair: same kind, variant and NBT, part stacks, fitting by the client registry\'s size; never unstackable items; a rejected merge falls back to no craft (never a blind craft)', async (t) => {
    const lines = quiet(t);
    const variants = fakeWorld({ slots: fullInventory([['pyrotech_compat:rock_igneous', 20, 0], ['pyrotech_compat:rock_igneous', 10, 2]]) });
    useRegistry(t, variants.bot);
    assert.equal(mergePair(variants.bot), null, 'two variants');
    const big = fakeWorld({ slots: fullInventory([['pyrotech_compat:rock_igneous', 40], ['pyrotech_compat:rock_igneous', 40]]) });
    __setRegistryForTest(big.bot.registry);
    const max = big.bot.registry.itemsByName['pyrotech_compat:rock_igneous'].stackSize;
    assert.equal(mergePair(big.bot) === null, 80 > max, `40 + 40 against a stack size of ${max}`);
    const tools = fakeWorld({ slots: fullInventory([['stone_axe', 1], ['stone_axe', 1]]) });
    __setRegistryForTest(tools.bot.registry);
    assert.equal(mergePair(tools.bot), null, 'unstackable');
    // A merge the server rejects (the guard's retry failed too): no slot, and the craft is refused before bot.craft.
    const w = fakeWorld({ slots: fullInventory([[PILE, 70], ['pyrotech_compat:rock_igneous', 20], ['pyrotech_compat:rock_igneous', 10]]) });
    __setRegistryForTest(w.bot.registry);
    const { calls, dropped } = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    w.bot.moveSlotItem = () => Promise.reject(new Error('Server rejected transaction for clicking on slot 11, on window with id 0.'));
    assert.equal(await freeSlotByMerge(w.bot), false);
    assert.ok(lines.some(l => /^\[inventory\] full: the merge of 10 pyrotech_compat:rock_igneous from slot 11 onto the 20 in slot 10 failed \(Server rejected/.test(l)), lines.join('\n'));
    const r = await skills.craftRecipeResult(w.bot, 'dirt', 2);
    assert.deepEqual([r.ok, r.code, calls, dropped], [false, 'no-room', [], []]);
});

test('soak 19 B: no merge, and a craft that must empty an ingredient\'s stack (the #688 rule): one craft into that slot, then the rest onto it; a result that cannot stack says how many more need a slot', async (t) => {
    quiet(t);
    // Unstackable ingredients (an axe per craft) in two slots: the first craft empties one of them, whichever.
    const w = fakeWorld({ slots: fullInventory([['stone_axe', 1], ['stone_axe', 1]]) });
    useRegistry(t, w.bot);
    assert.equal(craftEmptiesStack(w.bot, { stone_axe: 1 }), true);
    assert.equal(await makeCraftRoom(w.bot, 'stone_button', { stone_axe: 1 }), 'one');
    const { calls, dropped } = withRecipe(w, { result: 'stone_button', input: 'stone_axe', per: 1 });
    assert.equal(await skills.craftRecipe(w.bot, 'stone_button', 2), true, w.bot.output);
    assert.deepEqual([calls, dropped, count(w, 'stone_button')], [[1, 1], [], 2], 'one craft, then the rest onto its stack');
    // A result that does not stack (a bow): the first goes in the emptied slot; the second would be thrown, so it is not made.
    const bows = fakeWorld({ slots: fullInventory([['stone_axe', 1], ['stone_axe', 1]]) });
    __setRegistryForTest(bows.bot.registry);
    const b = withRecipe(bows, { result: 'bow', input: 'stone_axe', per: 1 });
    assert.equal(await skills.craftRecipe(bows.bot, 'bow', 2), true, bows.bot.output);
    assert.deepEqual([b.calls, b.dropped, count(bows, 'bow')], [[1], [], 1]);
    assert.match(bows.bot.output, /Crafted 1 of 2 bow; 1 more needs a free slot first \(your inventory is full\): free a slot \(!discard something you do not need\), then craft again\. You now have 1 bow\./);
    // The rule alone (makeCraftRoom tries a merge before it): 4 + 66 piles empty no stack for sure; 70 asked of 70 does.
    const piles = fakeWorld({ slots: fullInventory([[PILE, 4], [PILE, 66]]) });
    __setRegistryForTest(piles.bot.registry);
    assert.equal(craftEmptiesStack(piles.bot, { [PILE]: 4 }), false, '70 - 4 is not fewer than 2 stacks');
    assert.equal(craftEmptiesStack(piles.bot, { [PILE]: 70 }), true);
});

test('soak 19 B: the model\'s !craftRecipe("dirt", 2) with the inventory full and no way to free a slot: refused before crafting, K1\'s [result] line with code no-room, a Recent failure', async (t) => {
    const lines = quiet(t);
    const w = fakeWorld({ slots: fullInventory([[PILE, 70]]) });
    useRegistry(t, w.bot);
    const { calls, dropped } = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    const agent = {
        name: 'FRCFLD', blocked_actions: [], history: { facts: emptyFacts() }, bot: w.bot,
        actions: { stop: () => Promise.resolve(), runAction: async (label, fn) => { w.bot.output = ''; await fn(); return { success: true, message: `Action output:\n${w.bot.output}`, interrupted: false, timedout: false }; } },
    };
    const reply = await executeCommand(agent, '!craftRecipe("dirt", 2)');
    assert.deepEqual([calls, dropped], [[], []]);
    assert.match(reply, /Could not craft dirt(:0)?: your inventory is full .*no stack would empty/, reply);
    const result = lines.filter(l => l.startsWith('[result] cmd=!craftRecipe'));
    assert.equal(result.length, 1, lines.join('\n'));
    assert.match(result[0], / ok=false code=no-room /);
    assert.equal(agent.history.facts.failures.at(-1)?.code, 'no-room');
});

test('soak 19 B: unchanged with room: a free slot, or a stack of the result with room, crafts as before in one bot.craft', async (t) => {
    const lines = quiet(t);
    const free = fakeWorld({ slots: { 9: [PILE, 70] } });
    useRegistry(t, free.bot);
    const a = withRecipe(free, { result: 'dirt', input: PILE, per: 4 });
    await craftMore(free.bot, 'dirt', 5, skills.craftRecipe);
    assert.deepEqual([a.calls, a.dropped, count(free, 'dirt')], [[5], [], 5]);
    const stack = fakeWorld({ slots: fullInventory([[PILE, 70], ['dirt', 3]]) });
    __setRegistryForTest(stack.bot.registry);
    const b = withRecipe(stack, { result: 'dirt', input: PILE, per: 4 });
    await craftMore(stack.bot, 'dirt', 4, skills.craftRecipe);
    assert.deepEqual([b.calls, b.dropped, count(stack, 'dirt')], [[4], [], 7]);
    assert.ok(!lines.some(l => l.startsWith('[inventory] full: ') || l.startsWith('[shelter] inventory full')), lines.join('\n'));
});

test('soak 19 B: craftByFill (the rotn-data fill path) is guarded too: rhyolite 5 in one stack, full: refused before the craft (was crafted, then thrown)', async (t) => {
    quiet(t);
    const w = fakeWorld({ slots: { ...fullInventory([['pyrotech_compat:rock_igneous', 5, 2]]), 5: ['undergroundbiomes:igneous_cobble', 1, 2] } });
    useRegistry(t, w.bot);
    w.bot.inventory.slots[5] = null; // the armour slot only put the cobble in the fake registry
    const { cobbleRecipes } = await import('./library/cobble.js');
    const rhy = cobbleRecipes().find(c => /rock_igneous:2$/.test(c.rock));
    const calls = [];
    w.bot.craft = () => { calls.push(1); return Promise.resolve(); };
    const n0 = w.bot.output.length;
    const ok = await skills.craftByFill(w.bot, rhy.gives, 1, { recipeId: rhy.recipeId, requiresTable: false, ready: true, inputs: [], how: 'from your rocks' });
    assert.equal(ok, false);
    assert.deepEqual(calls, []);
    assert.equal(w.bot.rotnFail.code, 'no-room');
    assert.match(w.bot.output.slice(n0), /Could not craft undergroundbiomes:igneous_cobble:2: your inventory is full \(no free slot, no undergroundbiomes:igneous_cobble:2 stack with room\), and no stack would empty/);
});

// ---- #688's queued nits (after soak 19) ----
/** The #688 tests' cobble craft: 4 rocks of the recipe's kind from the first stacks; the cobble onto its stack, a free slot, or thrown. */
function cobbleCraft(w, crafted) {
    return (recipe) => Promise.resolve().then(() => {
        const reg = w.bot.registry;
        const slots = w.bot.inventory.slots;
        const inId = (recipe.delta ?? []).find(d => d.count < 0)?.id ?? recipe.ingredients?.[0]?.id;
        const inMeta = (recipe.delta ?? []).find(d => d.count < 0)?.metadata ?? 0;
        let need = 4;
        for (let i = 9; i <= 44 && need > 0; i++) {
            const s = slots[i];
            if (s && s.type === inId && (s.metadata ?? 0) === inMeta) { const k = Math.min(need, s.count); s.count -= k; need -= k; if (s.count === 0) slots[i] = null; }
        }
        const outName = reg.items[recipe.result.id].name;
        const outMeta = recipe.result.metadata ?? 0;
        crafted.push(`${outName}:${outMeta}`);
        const stack = slots.slice(9, 45).find(s => s && s.type === recipe.result.id && (s.metadata ?? 0) === outMeta && s.count < 64);
        if (stack) { stack.count += 1; return; }
        const free = slots.findIndex((s, i) => i >= 9 && i <= 44 && !s);
        if (free >= 0) { w.give(outName, 1, outMeta); return; }
        w.bot.emit('craftResultDropped', { name: outName, metadata: outMeta, count: 1, thrown: 1, position: w.bot.entity.position.floored() });
    });
}
function fullWith(t, stacks) {
    const w = fakeWorld({ slots: { ...fullInventory(stacks), 5: ['undergroundbiomes:igneous_cobble', 1, 2] } });
    useRegistry(t, w.bot);
    w.bot.inventory.slots[5] = null;
    const crafted = [];
    w.bot.craft = cobbleCraft(w, crafted);
    return { w, crafted };
}

test('#688 nits: the partial line says "1 more needs" and why the crafts the rocks could not make were not made; the no-room why fits split stacks ("would empty none of its rock stacks")', async (t) => {
    quiet(t);
    // Komatiite 4 (one craft frees its slot), rhyolite 5 (no slot freed): 3 asked, 1 made, 1 for want of a slot, 1 for want of rocks.
    const { w, crafted } = fullWith(t, [['pyrotech_compat:rock_igneous', 4, 6], ['pyrotech_compat:rock_igneous', 5, 2]]);
    assert.equal(await skills.craftRecipe(w.bot, 'cobblestone', 3), true, w.bot.output);
    assert.deepEqual(crafted, ['undergroundbiomes:igneous_cobble:6']);
    assert.match(w.bot.output, /Made 1 of 3 cobblestone; 1 more needs a free slot first \(your inventory is full\): free a slot \(!discard something you do not need\), then craft again; 1 more needs 4 rocks of one kind \(you have 5 pyrotech_compat:rock_igneous:2\): collect more with !collectBlocks\("pyrotech:rock", 8\)\./, w.bot.output);
    // Rocks short only (room for all): said too.
    const roomy = fakeWorld({ slots: { 9: ['pyrotech_compat:rock_igneous', 6, 6], 5: ['undergroundbiomes:igneous_cobble', 1, 6] } });
    __setRegistryForTest(roomy.bot.registry);
    roomy.bot.inventory.slots[5] = null;
    roomy.bot.craft = cobbleCraft(roomy, []);
    assert.equal(await skills.craftRecipe(roomy.bot, 'cobblestone', 2), true, roomy.bot.output);
    assert.match(roomy.bot.output, /Made 1 of 2 cobblestone; 1 more needs 4 rocks of one kind \(you have 2 pyrotech_compat:rock_igneous:6\): collect more/, roomy.bot.output);
    // Split stacks that cannot merge past the stack size, none emptied for sure: the why fits them.
    const max = w.bot.registry.itemsByName['pyrotech_compat:rock_igneous']?.stackSize ?? 64;
    const split = fullWith(t, [['pyrotech_compat:rock_igneous', max - 1, 6], ['pyrotech_compat:rock_igneous', max - 1, 6]]);
    const r = await skills.craftRecipeResult(split.w.bot, 'cobblestone', 1);
    assert.equal(r.code, 'no-room', split.w.bot.output);
    assert.match(r.why, /a craft from your rock kind would empty none of its rock stacks, so the cobble would be thrown on the ground\./, r.why);
    assert.deepEqual(split.crafted, []);
});
