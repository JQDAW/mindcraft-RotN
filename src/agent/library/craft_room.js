// Soak 18 S18c (rotn-data's finding, /home/rv/s18-cobble-variant.md; dl:2142-2149, dl:2311-2352): a craft with the
// inventory full. "Could not craft undergroundbiomes:igneous_cobble:2: the craft gave no ...": 36 stacks, the 4
// rhyolite rocks came from a stack of 5 (1 left, so no slot freed), and the cobble had nowhere to go: mineflayer's
// putAway threw it on the ground, where a full inventory cannot pick it up. net-forge's #682 emits
// 'craftResultDropped' inside bot.craft for that. These say before a craft whether its result has room, and after it
// what was thrown.
import * as inv from './inventory_view.js';
import { itemMatches } from './rotn_names.js';

const stackMax = (bot, s) => s?.stackSize ?? bot?.registry?.items?.[s?.type]?.stackSize ?? 64;

/** No free main or hotbar slot (9-44). */
export const inventoryFull = (bot) => inv.freeUsableSlot(bot) === null;

/** A held stack of `name` (its variant, e.g. "undergroundbiomes:igneous_cobble:2") with room for more. */
export function roomFor(bot, name) {
    const items = bot?.inventory?.items?.() ?? [];
    return items.some(s => itemMatches(s, name) && (s.count ?? 0) < stackMax(bot, s));
}

/** Whether a craft's result of `name` has somewhere to go now: a free slot, or a stack of it with room. */
export const resultHasRoom = (bot, name) => !inventoryFull(bot) || roomFor(bot, name);

/**
 * #696 review 1: how many of `name` the inventory takes now (its capacity, not room for one): each free usable slot
 * holds `max` (the result's stack size, from the recipe's result id), and each held stack of it its room up to its
 * stack size. 126 of 128 dirt and a full inventory take 2; a free slot and no sticks take 64.
 * #696 round 2 review 1: `result` {id, metadata}: the recipe's own result, matched by type and metadata with no NBT
 * (a bare "planks" matches every variant, and room in oak planks is none for spruce ones).
 */
export function resultCapacity(bot, name, max = 64, result = null) {
    const usable = inv.view(bot).usable;
    const free = Math.max(0, inv.SLOTS.USABLE_TO - inv.SLOTS.USABLE_FROM + 1 - usable.length);
    const same = result?.id != null
        ? (s) => s.type === result.id && (s.metadata ?? 0) === (result.metadata ?? 0) && s.nbt == null
        : (s) => itemMatches(s, name);
    const room = usable.filter(same).reduce((k, s) => k + Math.max(0, stackMax(bot, s) - (s.count ?? 0)), 0);
    return free * max + room;
}

/** #696 round 2 review 4: a result's stack size by its name ("dirt:0", "biomesoplenty:dirt:1"), from the registry. */
export function stackSizeOf(bot, name) {
    const bare = String(name ?? '').replace(/:\d+$/, '');
    const items = bot?.registry?.itemsByName ?? {};
    return (items[bare] ?? items[bare.replace(/^minecraft:/, '')])?.stackSize ?? 64;
}

/**
 * Watch bot.craft for results thrown on the ground (#682 'craftResultDropped'). The listener never throws (a
 * throwing listener would make bot.craft reject after the throw). Returns {drops, stop}.
 */
export function watchCraftDrops(bot) {
    const drops = [];
    const onDrop = (ev) => {
        try { drops.push({ name: ev?.name ?? null, metadata: ev?.metadata ?? 0, count: ev?.count ?? null, thrown: ev?.thrown ?? 0, position: ev?.position ?? null }); } catch { /* never throw here */ }
    };
    try { bot?.on?.('craftResultDropped', onDrop); } catch { /* no events */ }
    return { drops, stop: () => { try { bot?.removeListener?.('craftResultDropped', onDrop); } catch { /* gone */ } } };
}

const at = (p) => (p && Number.isFinite(p.x) ? ` at ${p.x}, ${p.y}, ${p.z}` : '');

/**
 * The why of a craft whose result count did not rise: the result was thrown (drops), or the inventory was full with no
 * stack of it with room. Null when neither (some other cause).
 */
export function noRoomWhy(bot, itemName, drops = []) {
    const thrown = drops.reduce((n, d) => n + (d.thrown ?? 0), 0);
    if (thrown > 0) {
        const d = drops.filter(x => (x.thrown ?? 0) > 0).at(-1);
        return `the craft made it, but your inventory is full (no free slot, no ${itemName} stack with room), so ${thrown} ${d.name ?? itemName} `
            + `${thrown === 1 ? 'was' : 'were'} thrown on the ground${at(d.position)}: free a slot (!discard something you do not need), then pick it up`;
    }
    if (inventoryFull(bot) && !roomFor(bot, itemName))
        return `your inventory is full (no free slot, no ${itemName} stack with room), so the result had nowhere to go: free a slot first (!discard something you do not need)`;
    return null;
}

/** The inventory's own stacks matching `name` (bot.inventory.items(): 9-44, never the off hand; #688 review 2). */
const inventoryStacks = (bot, name) => (bot?.inventory?.items?.() ?? []).filter(s => s && itemMatches(s, name));

/**
 * Soak 19 (B), #688's rule for any craft: whether one craft that takes `per` of each ingredient ({name: per}) must
 * empty one of an ingredient's inventory stacks, wherever the craft takes them from: the items left are fewer than
 * its stacks (4 in one stack; 2 + 2; never 70 in one, nor 4 + 66). That emptied slot is where the result goes.
 */
export function craftEmptiesStack(bot, ingredients) {
    return Object.entries(ingredients ?? {}).some(([name, per]) => {
        const stacks = inventoryStacks(bot, name);
        const held = stacks.reduce((k, s) => k + (s.count ?? 0), 0);
        return per > 0 && stacks.length > 0 && held >= per && held - per < stacks.length;
    });
}

/** Two part stacks of one item (same kind, variant and NBT) that fit in one stack by the client registry's size. */
export function mergePair(bot) {
    const seen = new Map();
    // Round 17 V: the stacks through the inventory view (slots 9-44, each with its slot), never bot.inventory.slots.
    for (const s of inv.view(bot).usable) {
        if (!s || !Number.isInteger(s.slot)) continue;
        // The client registry's stack size: never above the server's (StackUp only raises it), so the merge fits there too.
        const max = bot?.registry?.items?.[s.type]?.stackSize ?? s.stackSize ?? 64;
        if (max <= 1 || s.count >= max) continue;
        const key = `${s.type}:${s.metadata ?? 0}:${JSON.stringify(s.nbt ?? null)}`;
        const other = seen.get(key);
        // The smaller stack moves onto the larger (fewer items on the cursor).
        if (other && other.count + s.count <= max) return other.count <= s.count ? { from: other, to: s, max } : { from: s, to: other, max };
        if (!other || s.count < other.count) seen.set(key, s);
    }
    return null;
}

/**
 * Soak 19 (B, the lead's answer 4): free one slot with no loss: one pair (mergePair) moved together (bot.moveSlotItem,
 * guarded: a rejected click resyncs and is tried once more), then checked: a free slot now. One "[inventory]" line.
 * Returns whether a slot is free after it.
 */
export async function freeSlotByMerge(bot) {
    const pair = mergePair(bot);
    if (!pair || typeof bot?.moveSlotItem !== 'function') return false;
    const { from, to } = pair;
    const what = `${from.count} ${from.name}${from.metadata ? `:${from.metadata}` : ''} from slot ${from.slot} onto the ${to.count} in slot ${to.slot}`;
    try {
        await bot.moveSlotItem(from.slot, to.slot);
    } catch (err) {
        console.log(`[inventory] full: the merge of ${what} failed (${err?.message ?? err})`);
        return false;
    }
    const ok = !inventoryFull(bot);
    console.log(`[inventory] full: merged ${what}${ok ? ': a slot is free' : ', but no slot is free after it'}`);
    return ok;
}

/**
 * Soak 19 (B, the lead's answers 3 and 4): before a craft of `name` whose result (`per` of it) the inventory cannot take
 * now: (1) a merge frees a slot; else (2) one craft that must empty an ingredient's stack; else (3) none (it would be
 * thrown on the ground; no junk is tossed). 'room', 'one' or 'none'.
 */
export async function makeCraftRoom(bot, name, ingredients, { per = 1, max = 64, result = null, state = null } = {}) {
    // #696 review 1: room for one craft's whole result (`per` of it), not for one item.
    if (resultCapacity(bot, name, max, result) >= per) return 'room';
    // #696 round 2 review 5 (the lead's rule: one pair): at most one merge per craft call (`state`, the caller's).
    if (!state?.merged) {
        if (state) state.merged = true;
        if (await freeSlotByMerge(bot) && resultCapacity(bot, name, max, result) >= per) return 'room';
    }
    return craftEmptiesStack(bot, ingredients) ? 'one' : 'none';
}

/** Soak 19 (B): why a craft is not made with no room (code no-room), after "Could not craft <name>: ". */
export const noRoomText = (name) => `your inventory is full (no free slot, no ${name} stack with room), and no stack would empty, `
    + 'so the result would be thrown on the ground: free a slot first (!discard something you do not need), then craft again';
