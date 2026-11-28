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
import { craftEmptiesStack, mergePair, freeSlotByMerge, makeCraftRoom, resultCapacity } from './library/craft_room.js';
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
    const junk = ['sand', 'gravel', 'cobblestone', 'compass', 'clock', 'log', 'wool', 'string', 'bone', 'feather', 'flint', 'clay_ball', 'brick', 'paper', 'book', 'arrow', 'coal', 'leather', 'apple', 'bread', 'wheat', 'wheat_seeds', 'sugar', 'egg', 'snowball', 'reeds', 'cactus', 'glass', 'stone', 'sapling', 'torch', 'ladder', 'fence', 'gold_nugget', 'iron_ingot', 'gold_ingot', 'diamond'];
    for (const n of junk) { if (i > 44) break; slots[i++] = [n, 1]; }
    return slots;
}

/**
 * The 2x2 grid's recipes (each `result` x `gives` from `per` of `input`; mineflayer's Recipe shape for recipeIngredients),
 * and a bot.craft that crafts `count` one at a time as mineflayer's putAway does: the inputs from the first stacks, the
 * result onto stacks of it up to their stack size, then into free slots, the rest thrown (#682's craftResultDropped).
 */
function withRecipes(w, specs) {
    const reg = w.bot.registry;
    const byId = new Map();
    for (const { result, input, per, resultMeta = 0, inputMeta = 0, gives = 1 } of specs) {
        const out = reg.ensureItem(result), inp = reg.ensureItem(input);
        byId.set(out.id, { result: { id: out.id, metadata: resultMeta, count: gives }, inShape: null, ingredients: [{ id: inp.id, metadata: inputMeta, count: -per }], delta: [{ id: inp.id, metadata: inputMeta, count: -per }, { id: out.id, metadata: resultMeta, count: gives }], requiresTable: false, spec: { result, out, inp, per, resultMeta, gives } });
    }
    w.bot.recipesFor = (id) => (byId.has(id) ? [byId.get(id)] : []);
    w.bot.armorManager ??= { equipAll() {} }; // craftRecipe's last step (upstream)
    const calls = [], dropped = [];
    w.bot.on('craftResultDropped', (ev) => dropped.push(ev));
    w.bot.craft = (r, count = 1) => Promise.resolve().then(() => {
        calls.push(count);
        const { result, out, inp, per, resultMeta, gives } = r.spec;
        const slots = w.bot.inventory.slots;
        const max = out.stackSize ?? 64;
        for (let k = 0; k < count; k++) {
            let need = per;
            for (let i = 9; i <= 44 && need > 0; i++) {
                const s = slots[i];
                if (s && s.type === inp.id) { const take = Math.min(need, s.count); s.count -= take; need -= take; if (s.count === 0) slots[i] = null; }
            }
            let left = gives;
            for (const st of slots.slice(9, 45)) {
                if (left > 0 && st && st.type === out.id && (st.metadata ?? 0) === resultMeta && st.count < max) { const add = Math.min(left, max - st.count); st.count += add; left -= add; }
            }
            while (left > 0 && slots.findIndex((x, i) => i >= 9 && i <= 44 && !x) >= 0) { const add = Math.min(left, max); w.give(result, add, resultMeta); left -= add; }
            if (left > 0) w.bot.emit('craftResultDropped', { windowId: 0, windowType: 'minecraft:inventory', name: result, metadata: resultMeta, count: left, thrown: left, position: w.bot.entity.position.floored() });
        }
    });
    return { calls, dropped };
}
const withRecipe = (w, spec) => withRecipes(w, [spec]);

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

test('soak 19 B: no merge, and a craft that must empty an ingredient\'s stack (the #688 rule): one craft into that slot, then the rest onto it; an unstackable result, one at a time', async (t) => {
    quiet(t);
    // Unstackable ingredients (an axe per craft) in two slots: the first craft empties one of them, whichever.
    const w = fakeWorld({ slots: fullInventory([['stone_axe', 1], ['stone_axe', 1]]) });
    useRegistry(t, w.bot);
    assert.equal(craftEmptiesStack(w.bot, { stone_axe: 1 }), true);
    assert.equal(await makeCraftRoom(w.bot, 'stone_button', { stone_axe: 1 }), 'one');
    const { calls, dropped } = withRecipe(w, { result: 'stone_button', input: 'stone_axe', per: 1 });
    assert.equal(await skills.craftRecipe(w.bot, 'stone_button', 2), true, w.bot.output);
    assert.deepEqual([calls, dropped, count(w, 'stone_button')], [[1, 1], [], 2], 'one craft, then the rest onto its stack');
    // #696 review 1 (changed on purpose): a result that does not stack (a bow) from axes in two slots: each craft empties an
    // axe's slot, so both are crafted, one at a time, the room checked before each; none thrown.
    const bows = fakeWorld({ slots: fullInventory([['stone_axe', 1], ['stone_axe', 1]]) });
    __setRegistryForTest(bows.bot.registry);
    const b = withRecipe(bows, { result: 'bow', input: 'stone_axe', per: 1 });
    assert.equal(await skills.craftRecipe(bows.bot, 'bow', 2), true, bows.bot.output);
    assert.deepEqual([b.calls, b.dropped, count(bows, 'bow')], [[1, 1], [], 2]);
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

// ---- #696 review round 1 ----
test('#696 review 1: capacity, not room for one: 126 of 128 dirt and the inventory full, craftMore 5: 2 crafted (all it takes), none thrown, and the rest said', async (t) => {
    const lines = quiet(t);
    const w = fakeWorld({ slots: fullInventory([[PILE, 70], ['dirt', 126]]) });
    useRegistry(t, w.bot);
    assert.equal(w.bot.registry.itemsByName.dirt.stackSize, 128, 'the dump\'s (StackUp) stack size');
    assert.equal(resultCapacity(w.bot, 'dirt', 128), 2);
    const { calls, dropped } = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    await craftMore(w.bot, 'dirt', 5, skills.craftRecipe);
    assert.deepEqual([calls, dropped, count(w, 'dirt')], [[2], [], 128], 'was bot.craft(5) and 3 thrown');
    assert.match(w.bot.output, /Crafted 2 of 5 dirt(:0)?; 3 more need a free slot first \(your inventory is full\): free a slot \(!discard something you do not need\), then craft again\./, w.bot.output);
    assert.doesNotMatch(w.bot.output, /Successfully crafted/);
    void lines;
});

test('#696 review 1: a recipe that gives 4 (sticks), the stick stack nearly full and the inventory full: only the crafts whose 4 fit; the rest said in crafts', async (t) => {
    quiet(t);
    const w = fakeWorld({ slots: fullInventory([['stick', 250], ['planks', 100]]) });
    useRegistry(t, w.bot);
    const max = w.bot.registry.itemsByName.stick.stackSize;
    const { calls, dropped } = withRecipe(w, { result: 'stick', input: 'planks', per: 2, gives: 4 });
    assert.equal(await skills.craftRecipe(w.bot, 'stick', 40), true, w.bot.output);
    const fit = Math.floor((max - 250) / 4);
    assert.deepEqual([calls, dropped], [[fit], []], `${max - 250} free in the stack: ${fit} crafts of 4`);
    assert.match(w.bot.output, new RegExp(`Crafted ${fit} of 40 crafts of stick; ${40 - fit} more crafts \\(4 each\\) need a free slot first`), w.bot.output);
    // One free slot (no stick held): it takes a whole stack's worth; the loop checks again before each batch.
    const oneSlots = fullInventory([['planks', 128], ['planks', 100]]);
    delete oneSlots[44];
    const one = fakeWorld({ slots: oneSlots });
    __setRegistryForTest(one.bot.registry);
    const o = withRecipe(one, { result: 'stick', input: 'planks', per: 2, gives: 4 });
    assert.equal(await skills.craftRecipe(one.bot, 'stick', 100), true, one.bot.output);
    assert.deepEqual(o.dropped, [], 'nothing thrown');
    assert.equal(o.calls[0], Math.floor(max / 4), 'the first batch: one stack of sticks');
    assert.equal(o.calls.reduce((a, b) => a + b, 0), 100, `the planks' first stack emptied, so the rest fit: ${o.calls}`);
});

test('#696 review 1: craftByFill checks room for a craft\'s whole result (recipe.result.count), not one item', async (t) => {
    quiet(t);
    const { cobbleRecipes } = await import('./library/cobble.js');
    const rhy = cobbleRecipes().find(c => /rock_igneous:2$/.test(c.rock));
    const w = fakeWorld({ slots: { ...fullInventory([['pyrotech_compat:rock_igneous', 12, 2], ['undergroundbiomes:igneous_cobble', 127, 2]]) } });
    useRegistry(t, w.bot);
    const max = w.bot.registry.itemsByName['undergroundbiomes:igneous_cobble'].stackSize;
    w.bot.inventory.slots[10].count = max - 1; // room for one
    const calls = [];
    w.bot.craft = (r) => { calls.push(r.result.count); w.bot.inventory.slots[10].count += r.result.count; w.bot.inventory.slots[9].count -= 4; return Promise.resolve(); };
    // rotn-data's cobble recipe gives 1: room for one is room for the craft; then no room, and 12 - 4 = 8 rocks in one
    // stack empty none: stopped, said. (craftByFill reads recipe.result.count: a fill recipe that gives 4 needs room for 4.)
    const ok = await skills.craftByFill(w.bot, rhy.gives, 2, { recipeId: rhy.recipeId, requiresTable: false, ready: true, inputs: [], how: 'from your rocks' });
    assert.equal(ok, true);
    assert.deepEqual(calls, [1]);
    assert.match(w.bot.output, /Crafted 1 of 2 undergroundbiomes:igneous_cobble:2 from your rocks; your inventory is full/);
});

test('#696 review 2, 3: craftMore says the no-room once per build (latched while the inventory stays full), and tries the next pile kind (its dirt may have room)', async (t) => {
    const lines = quiet(t);
    const LOAMY = 'contenttweaker:loamy_dirt_pile';
    const w = fakeWorld({ slots: fullInventory([[LOAMY, 8], [PILE, 70], ['dirt', 3]]) });
    useRegistry(t, w.bot);
    const { calls, dropped } = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    // The loamy kind's dirt (Biomes O' Plenty's) has no stack with room: craftRecipe refuses it (no-room). (The fake
    // registry has no recipe for it, so that refusal is given here; BWM's dirt goes through craftRecipe.)
    const tried = [];
    const craft = (bot, gives, n) => {
        tried.push(gives);
        if (/biomesoplenty/.test(gives)) { bot.rotnFail = { code: 'no-room', why: `Could not craft ${gives}: your inventory is full` }; return Promise.resolve(false); }
        return skills.craftRecipe(bot, gives, n);
    };
    const latch = new Set();
    await craftMore(w.bot, 'dirt', 2, craft, { latch });
    assert.deepEqual([calls, dropped, count(w, 'dirt')], [[2], [], 5], 'the loamy kind refused (no room for its dirt), BWM\'s crafted');
    assert.equal(lines.filter(l => l.startsWith('[shelter] inventory full: not crafting 2 biomesoplenty:dirt')).length, 1, lines.join('\n'));
    // The next out-of-blocks cell in the same build: the loamy kind is not tried or said again while still full.
    const n0 = w.bot.output.length;
    await craftMore(w.bot, 'dirt', 2, craft, { latch });
    assert.equal(lines.filter(l => l.startsWith('[shelter] inventory full: not crafting')).length, 1, 'said once per build');
    assert.doesNotMatch(w.bot.output.slice(n0), /biomesoplenty/);
    assert.equal(tried.filter(g => /biomesoplenty/.test(g)).length, 1, 'not tried again while full');
    // #696 round 2 review 4: the latch is on the capacity for its dirt: a stack of it with room (no free slot) lets it try again.
    const bop = w.bot.registry.ensureItem('biomesoplenty:dirt');
    w.bot.inventory.slots[44] = { name: bop.name, type: bop.id, count: 3, metadata: 0, stackSize: bop.stackSize, slot: 44 };
    await craftMore(w.bot, 'dirt', 2, craft, { latch });
    assert.equal(tried.filter(g => /biomesoplenty/.test(g)).length, 2, 'tried again once its dirt has room');
});

test('#696 review 4: a cobble shortfall that is no want of rocks (the craft failed) is not said as one', async (t) => {
    quiet(t);
    const w = fakeWorld({ slots: { 9: ['pyrotech_compat:rock_igneous', 8, 6], 5: ['undergroundbiomes:igneous_cobble', 1, 6] } });
    useRegistry(t, w.bot);
    w.bot.inventory.slots[5] = null;
    let n = 0;
    const crafted = [];
    const ok = cobbleCraft(w, crafted);
    w.bot.craft = (r) => (++n === 1 ? ok(r) : Promise.reject(new Error('the craft timed out')));
    assert.equal(await skills.craftRecipe(w.bot, 'cobblestone', 2), true, w.bot.output);
    assert.deepEqual(crafted, ['undergroundbiomes:igneous_cobble:6']);
    assert.doesNotMatch(w.bot.output, /rocks of one kind \(you have/, 'it had the rocks for both');
});

test('#696 review 6: a merge accepted but leaving no free slot is said and the craft refused; one the guard retried after a rejection that frees a slot lets it craft', async (t) => {
    const lines = quiet(t);
    const w = fakeWorld({ slots: fullInventory([[PILE, 70], ['pyrotech_compat:rock_igneous', 20], ['pyrotech_compat:rock_igneous', 10]]) });
    useRegistry(t, w.bot);
    const a = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    w.bot.moveSlotItem = () => Promise.resolve(); // accepted, but the server changed nothing (the slots as before)
    assert.equal(await freeSlotByMerge(w.bot), false);
    assert.ok(lines.includes('[inventory] full: merged 10 pyrotech_compat:rock_igneous from slot 11 onto the 20 in slot 10, but no slot is free after it'), lines.join('\n'));
    const r = await skills.craftRecipeResult(w.bot, 'dirt', 2);
    assert.deepEqual([r.code, a.calls, a.dropped], ['no-room', [], []]);
    // The guard (inventory_sync withCleanCursor) resyncs after a rejected click and tries once more: here that second try
    // moved the stack; freeSlotByMerge sees the slot free afterwards and the dirt is crafted.
    const w2 = fakeWorld({ slots: fullInventory([[PILE, 70], ['pyrotech_compat:rock_igneous', 20], ['pyrotech_compat:rock_igneous', 10]]) });
    __setRegistryForTest(w2.bot.registry);
    const b = withRecipe(w2, { result: 'dirt', input: PILE, per: 4 });
    const move = w2.bot.moveSlotItem;
    w2.bot.moveSlotItem = async (from, to) => { console.log('[inventory] moveSlotItem: Server rejected transaction; resyncing and trying once more'); await move(from, to); };
    await craftMore(w2.bot, 'dirt', 2, skills.craftRecipe);
    assert.deepEqual([b.calls, b.dropped, count(w2, 'dirt')], [[2], [], 2]);
});

// ---- #696 review round 2 ----
test('#696 round 2 review 1: the room is the recipe\'s own result: room in oak planks is none for spruce planks (full inventory, oak 8 short): refused, none thrown (was 8 spruce planks thrown)', async (t) => {
    quiet(t);
    const w = fakeWorld({ slots: fullInventory([['planks', 120, 0], ['log', 4, 1]]) });
    useRegistry(t, w.bot);
    const { calls, dropped } = withRecipe(w, { result: 'planks', resultMeta: 1, input: 'log', inputMeta: 1, per: 1, gives: 4 });
    const r = await skills.craftRecipeResult(w.bot, 'planks', 2);
    assert.deepEqual([r.ok, r.code, calls, dropped], [false, 'no-room', [], []], w.bot.output);
    // With room for spruce planks (a stack of them 4 short): one craft.
    const w2 = fakeWorld({ slots: fullInventory([['planks', 120, 0], ['planks', 124, 1], ['log', 4, 1]]) });
    __setRegistryForTest(w2.bot.registry);
    const b = withRecipe(w2, { result: 'planks', resultMeta: 1, input: 'log', inputMeta: 1, per: 1, gives: 4 });
    assert.equal(await skills.craftRecipe(w2.bot, 'planks', 2), true, w2.bot.output);
    assert.deepEqual([b.calls, b.dropped], [[1], []]);
});

test('#696 round 2 review 2: the partial line says the ingredients\' shortfall too', async (t) => {
    quiet(t);
    // 16 piles: 4 crafts' worth of 5 asked; room for 2; after them 8 piles in one stack empty none.
    const w = fakeWorld({ slots: fullInventory([[PILE, 16], ['dirt', 126]]) });
    useRegistry(t, w.bot);
    const { calls } = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    assert.equal(await skills.craftRecipe(w.bot, 'dirt', 5), true, w.bot.output);
    assert.deepEqual(calls, [2]);
    assert.match(w.bot.output, /Crafted 2 of 5 dirt; 2 more need a free slot first \(your inventory is full\): free a slot \(!discard something you do not need\), then craft again\. Not enough betterwithmods:dirt_pile(:0)? for 1 more\./, w.bot.output);
});

test('#696 round 2 review 3: craftByFill with a recipe that gives 4 (rotn-data\'s crafttweaker:stick): room for 2 sticks is no room; room for 4 is', async (t) => {
    quiet(t);
    const { craftNeeds } = await import('./library/craft_needs.js');
    for (const [have, want] of [[254, []], [252, [4]]]) {
        const w = fakeWorld({ slots: fullInventory([['stick', have], ['planks', 8]]) });
        useRegistry(t, w.bot);
        const needs = craftNeeds(w.bot, 'stick');
        assert.deepEqual([needs.recipeId, needs.gives.count], ['crafttweaker:stick', 4]);
        const made = [];
        w.bot.craft = (r) => { made.push(r.result.count); w.bot.inventory.slots[9].count += r.result.count; w.bot.inventory.slots[10].count -= 2; return Promise.resolve(); };
        const ok = await skills.craftByFill(w.bot, 'stick', 1, needs);
        assert.deepEqual(made, want, `${have} sticks: ${w.bot.output}`);
        assert.equal(ok, want.length > 0);
        if (!want.length) assert.equal(w.bot.rotnFail.code, 'no-room');
    }
});

test('#696 round 2 review 5 (the lead\'s rule: one pair): at most one merge per craft call; the next craft with no room is not made', async (t) => {
    const lines = quiet(t);
    const w = fakeWorld({ slots: fullInventory([['string', 60], ['pyrotech_compat:rock_igneous', 20], ['pyrotech_compat:rock_igneous', 10], ['sand', 5], ['sand', 6]]) });
    useRegistry(t, w.bot);
    const { calls, dropped } = withRecipe(w, { result: 'bow', input: 'string', per: 3 }); // a bow does not stack
    assert.equal(await skills.craftRecipe(w.bot, 'bow', 2), true, w.bot.output);
    assert.deepEqual([calls, dropped, count(w, 'bow')], [[1], [], 1]);
    assert.equal(lines.filter(l => l.startsWith('[inventory] full: merged')).length, 1, lines.join('\n'));
    assert.match(w.bot.output, /Crafted 1 of 2 bow; 1 more needs a free slot first/);
});

test('#696 round 2 review 6: a merge the server rejects once goes through the real guard (inventory_sync withCleanCursor: resync, then once more), and the slot it frees lets the dirt be crafted', async (t) => {
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    t.mock.method(console, 'warn', (...a) => lines.push(a.join(' ')));
    const { guardInventory, RESYNC_MS } = await import('./library/inventory_sync.js');
    const w = fakeWorld({ slots: fullInventory([[PILE, 70], ['pyrotech_compat:rock_igneous', 20], ['pyrotech_compat:rock_igneous', 10]]) });
    useRegistry(t, w.bot);
    const b = withRecipe(w, { result: 'dirt', input: PILE, per: 4 });
    const move = w.bot.moveSlotItem;
    let tries = 0;
    w.bot.moveSlotItem = (from, to) => (++tries === 1 ? Promise.reject(new Error(`Server rejected transaction for clicking on slot ${from}, on window with id 0.`)) : move(from, to));
    guardInventory(w.bot);
    assert.equal(w.bot.moveSlotItem.rotnGuarded, true);
    const t0 = Date.now();
    await craftMore(w.bot, 'dirt', 2, skills.craftRecipe);
    assert.equal(tries, 2, 'the guard tried once more');
    assert.ok(lines.some(l => /^\[inventory\] moveSlotItem: Server rejected transaction .* Resyncing and trying once more\./.test(l)), lines.join('\n'));
    assert.ok(lines.includes('[inventory] full: merged 10 pyrotech_compat:rock_igneous from slot 11 onto the 20 in slot 10: a slot is free'), lines.join('\n'));
    assert.deepEqual([b.calls, b.dropped, count(w, 'dirt')], [[2], [], 2]);
    assert.ok(Date.now() - t0 <= RESYNC_MS + 2000);
});

// ---- #696 round 3 nits (in C) ----
test('#696 round 3 nit 1: a craft the ingredients limit to 0 (a variant mismatch) is a fail with code missing, so K1\'s [result] and Recent failures have it; no craft', async (t) => {
    quiet(t);
    const w = fakeWorld({ slots: { 9: ['log', 4, 1] } }); // spruce logs; the recipe asks for oak (meta 0)
    useRegistry(t, w.bot);
    const { calls } = withRecipe(w, { result: 'planks', input: 'log', inputMeta: 0, per: 1, gives: 4 });
    const r = await skills.craftRecipeResult(w.bot, 'planks', 2);
    assert.deepEqual([r.ok, r.code, calls], [false, 'missing', []], w.bot.output);
    assert.match(r.why, /^Not enough log(:0)? to craft 2, crafted 0\./, r.why);
    assert.equal(w.bot.rotnFail.code, 'missing');
});

test('#696 round 3 nit 2: the cobble path makes at most one merge per call: two rock kinds with no cobble room and two mergeable pairs: one merge line; the second kind is not crafted (its cobble has no room)', async (t) => {
    const lines = quiet(t);
    const w = fakeWorld({ slots: { ...fullInventory([['pyrotech_compat:rock_igneous', 5, 2], ['pyrotech_compat:rock_igneous', 5, 6], ['sand', 5], ['sand', 6], ['gravel', 3], ['gravel', 4]]), 5: ['undergroundbiomes:igneous_cobble', 1, 2] } });
    useRegistry(t, w.bot);
    w.bot.inventory.slots[5] = null; // the armour slot only put the cobble in the fake registry
    const crafted = [];
    w.bot.craft = cobbleCraft(w, crafted);
    const r = await skills.craftRecipeResult(w.bot, 'cobblestone', 2);
    assert.equal(r.ok, true, w.bot.output);
    assert.equal(lines.filter(l => l.startsWith('[inventory] full: merged')).length, 1, lines.join('\n'));
    assert.equal(crafted.length, 1, `${crafted}`);
    assert.match(w.bot.output, /Made 1 of 2 cobblestone; 1 more needs a free slot first/);
});
