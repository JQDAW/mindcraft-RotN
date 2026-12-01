import { setImmediate } from "node:timers";
import * as mc from "../../utils/mcdata.js";
import * as world from "./world.js";
import * as names112 from "./names112.js";
import { countItem, parseName, formatName, findItem, itemMatches, blockMatcher, variantMeta, inventoryKey, carriedItems } from "./rotn_names.js";
import { worldSources, itemVariants, toolAllows, allowedTool, allowedTools, toolUsesLeft, describeTool, stowCarried, isToolFor, handRoute } from "./rotn_sources.js";
import { craftNeeds, describeNeeds, fillNow, filledRecipe, missingText } from "./craft_needs.js";
import { isGenericCobble, cobbleChoices, cobbleRocksHeld, cobbleRecipes, ROCKS_PER_COBBLE } from "./cobble.js";
import { treeBase, canopyOf, standSpots, retreatFrom, sideFace, isBranch, isTrunkShell, isTreeLeaves, branchesNear, FALLING_TREE, FELL_PLAN } from "./felling.js";
import { oreMemberNames } from "../agenda_driver.js";
import { fallSafe, treeSafe, standsOnTree, supportBlock, isFirmGround, isUnsafeBlock, isLeafBlock, isTreePart, leafFromGround, itemOnGround, firstBelow, MAX_SAFE_DROP } from "./fall_safety.js";
import { wetOreSkip } from "./wet_ore.js";
import { standCheck, sameBlock, describeTarget } from "./stand_on.js";
import prismarineRecipe from "prismarine-recipe";
import { safeError } from "../safe_error.js";
import { DEATH_SPOT_RADIUS, sameDimension } from "./death_report.js";
import { shelterEnemy, threatPlan, markUnreachable, isUnreachable, UNREACHABLE, noteFightEnd, fightable, hurtingInReach, attackCooldownMs, attackSent, attackWatched, BLOCKED_REASONS, weaponRank, weaponOrder, attackPath, isWeaponItem } from "./threats.js";
import { logAte, fightJournal, swingLine, logWeapon, mobName } from "./survival_log.js";
import { waitText } from './wait_text.js';
import { returnGrid, clearCursor } from './inventory_sync.js';
import * as lines from './collect_lines.js';
import { digBudget, digLine, effectsText, DIG_STALL } from './pit.js';
import { foodKey, foodValue } from "./food.js";
import { walkPickaxeOk, bestPickaxe } from './pickaxe.js';
import { digRule } from './burrow.js';
import { guardedMovements, guardMovements, targetCheckMovements, walkFloorY, setCollectFloor, clearCollectFloor, collectFloorY, noteCollectDig, surfaceTargetBelowFloor, walksBackToFloor, WALK_GUARD } from './movements.js';
import { getItem as rotnItem, registryName as rotnRegistryName } from "../../../packages/rotn-data/index.js";
/**
 * Soak 14, #612 review 8: the item classes (rotn-data's) !consume may eat or drink although rotn-data has no food
 * value: foods, potions, milk, soups. A water bucket (ItemBucket) or wheat (Item) is no food.
 */
const EDIBLE_CLASS = /Food|Potion|BucketMilk|Soup|Stew|Drink/i;
export const CONSUME_TRY_MS = 3000;
import { FORAGE, forageTarget, forageInfo, usable, plantSafe, markTried, breakRefusal, rightClickRefusal, touchHazards, forageSeenText } from "./foraging.js";
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import settings from "../../../settings.js";
import * as inv from './inventory_view.js';
import { fail, resultOf, cellText } from './results.js';
import { resultHasRoom, resultCapacity, watchCraftDrops, noRoomWhy, makeCraftRoom, freeSlotByMerge, noRoomText } from './craft_room.js';
import { awaitDrop, DROP_WAIT } from './drop_wait.js';

const blockPlaceDelay = settings.block_place_delay == null ? 0 : settings.block_place_delay;
const useDelay = blockPlaceDelay > 0;

export function log(bot, message) {
    bot.output += message + '\n';
}

async function autoLight(bot) {
    if (world.shouldPlaceTorch(bot)) {
        try {
            const pos = world.getPosition(bot);
            return await placeBlock(bot, 'torch', pos.x, pos.y, pos.z, 'bottom', true);
        } catch (err) {return false;}
    }
    return false;
}

// weaponRank moved to threats.js (soak 7 (e): the fallback of weaponOrder); re-exported for its callers.
export { weaponRank };

/**
 * Hold the best weapon (else a pickaxe or shovel). Never throws (G3 round 7 B: a rejected click
 * here ended self_defense, and the bot died without hitting back): when the equip fails, the fight
 * goes on with what is in hand. Whether the weapon is held. `fight.equipFailed`: after the first
 * failed equip of a fight, no more are tried in it (#296 review 2: each try can wait about 11 s for
 * an unanswered click and its retry, while the bot does not attack).
 */
/**
 * Soak 11 (A3, the lead): a build or a repair leaves a block in the main hand (21:04 the bot died
 * holding dirt; Corpse Complex keeps only the main hand, the off hand and the armour, so the club in
 * the inventory dropped). Out of fights the weapon is kept in the off hand (WEAPON_HAND.offHand; the
 * lead, after rotn-data: Corpse Complex keeps the off hand, normal attacks and right-clicks use only
 * the main hand, and the club has no off-hand restriction); a fight takes it into the main hand
 * (equipHighestAttack) and it goes back after (here, at the fight's end and after every build or
 * repair). With offHand false, the main hand. Returns whether a weapon is where it should be.
 */
export const WEAPON_HAND = { offHand: true };
/** A pickaxe (rotn-data's tool class, or the name), never a weapon. */
export const isPickaxeItem = (item) => !!item?.name && !isWeaponItem(item)
    && (/_pickaxe$/.test(item.name) || (() => { try { return Number.isInteger(rotnItem(rotnRegistryName(item.name))?.toolClasses?.pickaxe); } catch { return false; } })());
const pickLevel = (item) => { try { return rotnItem(rotnRegistryName(item.name))?.toolClasses?.pickaxe ?? 0; } catch { return 0; } };
/**
 * Soak 14 (F2, the lead): a pickaxe kept in the off hand (rearmWeapon) is out of the tool lookups' sight (mineflayer's
 * inventory.items() leaves the off hand out): before a dig it goes back into the inventory; rearmWeapon puts it
 * back after. True when one was moved.
 */
export async function offHandToolBack(bot) {
    const off = inv.offHand(bot);
    if (!off || !isPickaxeItem(off)) return false;
    const slot = bot.inventory?.firstEmptyInventorySlot?.();
    const empty = Number.isInteger(slot) && slot >= 0 ? slot : null; // null (mineflayer) or -1: no free slot
    if (empty != null) {
        try { if ((await stowCarried(bot, isPickaxeItem, { resyncMs: 0 })).length > 0) return true; } catch { /* the swap below */ }
    }
    // #614 review 2: a full inventory (no slot to move it to): the off-hand pickaxe swapped straight into the main hand
    // (the main hand's stack goes to the off hand; #584 review 3's swap); rearmWeapon swaps them back after.
    try {
        await bot.equip(off, 'hand');
        console.log(`[inventory] ${empty == null ? 'no free slot' : 'the move failed'}: the ${off.name} swapped from the off hand into the main hand for the dig`);
        return true;
    } catch (err) {
        console.warn(`[inventory] the ${off.name} in the off hand could not be taken for the dig (${err?.message ?? err})`);
        return false;
    }
}
/**
 * Soak 20 (S20b, plan 5c): a night dig (the burrow's, the back-away's) takes the off-hand pickaxe out (offHandToolBack),
 * and only the job's end re-armed it; the 01:47:34 death came mid back-away, with the stone pickaxe in the inventory, and
 * lost it (Corpse Complex keeps only the main hand and the off hand). The pickaxe that was in the off hand when fn
 * started goes back there as soon as fn ends, also when it throws: once per dig loop (the caller's), not after each dig.
 * #708 review 2: only when the off hand is empty or holds the stack that was in the main hand (offHandToolBack's swap
 * with a full inventory); a shield or food put there since stays. One "[hands]" line when it moved.
 */
export async function withOffHandPickaxe(bot, fn) {
    const off = inv.offHand(bot);
    const name = off && isPickaxeItem(off) ? off.name : null;
    const mainBefore = bot.heldItem ?? null;
    // S21a (#713 round 3 nit 2): broken is judged by the count of pickaxes of that name, before and after (the held-slot
    // test said "broke" for one stowed to a free inventory slot, not held).
    const picks = () => { const v = inv.view(bot); return [...v.usable, v.offHand].filter(i => i?.name === name).length; };
    const before = name ? picks() : 0;
    try {
        return await fn();
    } finally {
        const now = inv.offHand(bot);
        // #708 round 2 review 4: what the off hand holds now against the main hand's stack before, by inv.sameStack (name,
        // metadata, NBT). The pickaxe itself by its name: a dig changes a 1.12 tool's metadata (its damage).
        if (name && now?.name !== name && (!now || inv.sameStack(now, mainBefore))) {
            // #708 nit 5: through the inventory view (slots 9-44, the main hand's hotbar slot among them).
            const it = inv.view(bot).usable.find(i => i.name === name);
            // #713 round 2 review 1, S21a: broken = fewer pickaxes of that name than before fn (the one found, if any, is a
            // spare). The free-slot path (offHandToolBack stowed it, equip moved the held slot to it): not broken, and its
            // put-back empties the held slot.
            const broke = picks() < before;
            if (it) {
                try {
                    await bot.equip(it, 'off-hand');
                    // #713 round 3 nit 1: a spare (the one the dig held broke) is no "back".
                    console.log(broke ? `[hands] a spare ${name} into the off hand after the dig (a death keeps the off hand)`
                        : `[hands] the ${name} back in the off hand after the dig (a death keeps the off hand)`);
                } catch (err) { console.warn(`[hands] the ${name} could not go back into the off hand (${err?.message ?? err})`); }
            }
            // #711 round 3 nit 1 (S21-pre): the pickaxe broke in the dig (it was swapped into the held slot), so the main hand
            // is empty till handsAfter's re-arm: the main hand's stack from before goes back into the held slot, from the off
            // hand, or (#713 review 2: a spare pickaxe of the same name was equipped above) from the spare's old slot. Only
            // into an empty held slot (#713 review 1: the dig's drop may have refilled it).
            await heldStackBack(bot, mainBefore, name, broke);
        }
    }
}
/**
 * withOffHandPickaxe's last step: mainBefore's stack back into an empty held slot (the pickaxe broke in the dig, or the
 * put-back emptied the slot the dig held it in: the free-slot path). Said as broken only when it broke (#713 round 2).
 */
async function heldStackBack(bot, mainBefore, name, broke) {
    if (bot.heldItem || !mainBefore || typeof bot.moveSlotItem !== 'function' || !Number.isInteger(bot.quickBarSlot)) return;
    const held = 36 + bot.quickBarSlot;
    const off = inv.offHand(bot);
    const from = off && inv.sameStack(off, mainBefore) ? inv.OFF_HAND
        : inv.view(bot).usable.find(i => i.slot !== held && inv.sameStack(i, mainBefore))?.slot ?? null;
    if (from == null) return;
    try {
        await bot.moveSlotItem(from, held);
        console.log(broke ? `[hands] the ${name} broke in the dig: the ${mainBefore.name} back in the main hand`
            : `[hands] the ${mainBefore.name} back in the main hand after the dig`);
    } catch (err) { console.warn(`[hands] the ${mainBefore.name} could not go back into the main hand (${err?.message ?? err})`); }
}
/**
 * #657 review 1: what rearmWeapon would do now, without a click: {moves: [{item, dest, what}], ok}, from its own
 * branches (the pickaxe to the off hand and the weapon to the main hand from the stone pickaxe on; with no pickaxe the
 * weapon in the off hand; a shield in the off hand stays; WEAPON_HAND.offHand). rearmWeapon carries out exactly these
 * moves, so the idle repair (hands.armsWrong) can never disagree with it.
 */
export function rearmNeeds(bot) {
    const items = bot?.inventory?.items?.() ?? [];
    const order = weaponOrder(attackPath(bot));
    const best = items.filter(i => isWeaponItem(i)).sort(order)[0] ?? null;
    const off = inv.offHand(bot);
    const canEquip = typeof bot?.equip === 'function';
    // #584 re-review (a): a full-inventory fight swaps the club into a hotbar slot and that slot's item
    // (dirt, say) into the off hand; equipping the weapon to the off hand swaps them back. Only a
    // shield there is kept (then the weapon goes to the main hand).
    const shield = !!off && !isWeaponItem(off) && /shield/.test(off.name ?? '');
    // Soak 14 (F2, the lead): from the stone pickaxe on, the best pickaxe goes in the off hand and the weapon in the
    // main hand: a death keeps both (Corpse Complex keeps the two hands), and a respawn can dig a hole shelter in
    // rock (death 2 lost the pickaxe: every later hole site was "not quick to dig by hand"). With no pickaxe, the
    // weapon in the off hand, as before.
    const pick = items.filter(isPickaxeItem).sort((a, b) => pickLevel(b) - pickLevel(a))[0] ?? null;
    const offPick = !!off && isPickaxeItem(off);
    const moves = [];
    if (WEAPON_HAND.offHand && !shield && (pick || offPick) && canEquip) {
        const pickMoves = !offPick || (pick && pickLevel(pick) > pickLevel(off));
        if (pickMoves) moves.push({ item: pick, dest: 'off-hand', what: 'pickaxe' });
        // The off hand's own stack comes into the inventory when the pickaxe takes its place.
        const after = pickMoves && off && isWeaponItem(off) ? [...items, off] : items;
        const weapons = after.filter(i => isWeaponItem(i)).sort(order);
        // #657 round 2 (b): the held item after that move: when the pickaxe is the held stack, the off hand's stack
        // takes its slot (bot.equip swaps them), so a weapon there is then held (no extra equip, no false line).
        const pickHeld = pickMoves && !!bot.heldItem && (bot.heldItem === pick || (bot.heldItem.slot != null && bot.heldItem.slot === pick?.slot));
        const heldAfter = pickHeld ? off : bot.heldItem;
        const held = heldAfter && isWeaponItem(heldAfter) ? heldAfter : null;
        if (held && !(weapons[0] && order(weapons[0], held) < 0)) return { moves, ok: true };
        if (!weapons[0]) return { moves, ok: !!held };
        moves.push({ item: weapons[0], dest: 'hand', what: 'weapon' });
        return { moves, ok: true };
    }
    if (WEAPON_HAND.offHand && !shield) {
        const offWeapon = !!off && isWeaponItem(off);
        // #584 nit 5: a better weapon in the inventory takes the off hand's place.
        if (offWeapon && !(best && order(best, off) < 0)) return { moves, ok: true };
        if (!best || !canEquip) return { moves, ok: offWeapon };
        moves.push({ item: best, dest: 'off-hand', what: 'weapon' });
        return { moves, ok: true };
    }
    // The main hand (with the flag off, or a shield in the off hand, which stays).
    if (bot?.heldItem && isWeaponItem(bot.heldItem)) return { moves, ok: true };
    if (!best || !canEquip) return { moves, ok: false };
    moves.push({ item: best, dest: 'hand', what: 'weapon' });
    return { moves, ok: true };
}

/**
 * #657 round 2 (a): the stack weaponOrder ranked, found again after the pickaxe's move: the off hand's weapon is now in
 * the pickaxe's old slot, any other weapon in its own slot. Failing that (the window changed), the weapons ranked again.
 */
function sameWeaponAfter(bot, ranked, movedPick) {
    const items = bot.inventory.items?.() ?? [];
    const slot = ranked.slot === inv.OFF_HAND ? movedPick?.slot : ranked.slot;
    return items.find(i => i.slot === slot && inv.sameStack(i, ranked))
        ?? items.filter(i => isWeaponItem(i)).sort(weaponOrder(attackPath(bot)))[0]
        ?? ranked;
}

export async function rearmWeapon(bot) {
    const { moves, ok } = rearmNeeds(bot);
    for (const m of moves) {
        // The weapon taken after the pickaxe's move: as the window has it now (the swap may have moved it).
        const item = m.what === 'weapon' && moves[0] !== m ? sameWeaponAfter(bot, m.item, moves[0].item) : m.item;
        await bot.equip(item, m.dest);
    }
    return ok;
}

export async function equipHighestAttack(bot, fight = null) {
    // #593 review 6: a fight's own object (defendSelf, defendInPlace) gets the journal line once; a call
    // outside a fight (an attack, the hunt's equip) logs no "none held".
    const inFight = !!fight;
    fight ??= {};
    // Soak 10 (W1): threats.isWeaponItem, the one weapon rule (never the crude axe or a Hit With Axe bark).
    const isWeapon = (item) => !!item && isWeaponItem(item);
    // Soak 7 (e): the best by damage per tick of cooldown on the path bot.attack takes (threats.weaponOrder).
    const order = weaponOrder(attackPath(bot));
    const best = (items) => items.filter(isWeapon).sort(order)[0] ?? null;
    // A weapon in the off hand (which threats.hasWeapon counts) is moved into the inventory when
    // it is better than any there, so it can be held in the main hand (#238 review 1 and nit 3).
    // Soak 12 (C, death 2): the fight held raw mutton with the club in the off hand, and nothing said why
    // (the texts below went only to the action's output). The way this returns false is logged to the
    // journal too, once per fight (fight.noWeaponSaid: the first one; later calls see its after-effects).
    const noWeapon = (why, { none = false } = {}) => {
        if (none && !inFight) return false;
        if (!fight.noWeaponSaid) { fight.noWeaponSaid = why; console.log(`[survival] no weapon in hand: ${why}; holding ${bot.heldItem?.name ?? 'nothing'}`); }
        return false;
    };
    const off = inv.offHand(bot);
    const inInventory = best(bot.inventory.items());
    if (isWeapon(off) && (!inInventory || order(off, inInventory) < 0)) {
        const full = (bot.inventory.firstEmptyInventorySlot?.() ?? null) === null;
        if (full) {
            // #584 review 3: with no free slot stowCarried cannot move it, and the bot fist-fought while
            // counted armed (hasWeapon counts the off hand). bot.equip moves it into a hotbar slot and that
            // slot's item into the off hand (a swap); rearmWeapon swaps them back after the fight.
            if (fight.equipFailed) return noWeapon(`an earlier equip of the ${off.name} failed this fight`);
            try {
                await bot.equip(off, 'hand');
                return true;
            } catch (err) {
                fight.equipFailed = true;
                log(bot, `Could not take the ${off.name} from the off hand into the main hand (${safeError(err)}); fighting with ${bot.heldItem?.name ?? 'bare hands'} for the rest of this fight.`);
                return noWeapon(`the ${off.name} could not be taken from the off hand (${safeError(err)})`);
            }
        }
        const moved = await stowCarried(bot, isWeapon, { resyncMs: 0 });
        if (!moved.length) log(bot, `Could not take the ${off.name} from the off hand.`); // #238 nit 2
        // Soak 12 (C): the moved stack may show in the inventory a tick later: read it back (2 ticks at most).
        for (let k = 0; moved.length && k < EQUIP_READBACK.tries && !best(bot.inventory.items()); k++) await new Promise(r => setTimeout(r, EQUIP_READBACK.stepMs));
        if (!moved.length && !best(bot.inventory.items())) return noWeapon(`the ${off.name} in the off hand did not move into the inventory`);
    }
    let weapon = best(bot.inventory.items());
    // #614 review 3: the no-weapon fallback sees the off hand too (rearmWeapon keeps the stone pickaxe there).
    if (!weapon)
        weapon = carriedItems(bot).find(item => item.name.includes('pickaxe') || item.name.includes('shovel')) ?? null;
    if (!weapon) return isWeapon(off) ? noWeapon(`the ${off.name} moved out of the off hand, but no weapon is in the inventory`) : noWeapon('none held', { none: true });
    if (fight.equipFailed) return noWeapon(`an earlier equip failed this fight`); // fighting with what is in hand (#296 review 2)
    if (bot.heldItem === weapon || (weapon.slot != null && bot.heldItem?.slot === weapon.slot)) return true;
    try {
        await bot.equip(weapon, 'hand');
        return true;
    } catch (err) {
        fight.equipFailed = true;
        log(bot, `Could not take the ${weapon.name} in hand (${safeError(err)}); fighting with ${bot.heldItem?.name ?? 'bare hands'} for the rest of this fight.`);
        return noWeapon(`the ${weapon.name} could not be taken in hand (${safeError(err)})`);
    }
}

/** Soak 12 (C): after the off-hand weapon is moved, how long equipHighestAttack waits for it to show (2 ticks). */
export const EQUIP_READBACK = { tries: 2, stepMs: 50 };

// The ingredients of one craft, keyed by canonical name: "planks:0" when the recipe pins
// a variant, "planks" when any will do (metadata null). mcdata's helper drops the meta,
// so a mixed stack could pass the limit and fail in bot.craft (#131 re-review nit).
function recipeIngredients(recipe) {
    const out = {};
    const add = (ingredient, n) => {
        if (!ingredient || ingredient.id < 0) return; // -1 is an empty slot
        const name = formatName(mc.getItemName(ingredient.id), ingredient.metadata ?? null);
        out[name] = (out[name] ?? 0) + n;
    };
    if (recipe.inShape) for (const ingredient of recipe.inShape.flat()) add(ingredient, ingredient.count);
    if (recipe.ingredients) for (const ingredient of recipe.ingredients) add(ingredient, -ingredient.count); // unshaped counts are negative
    return out;
}

/**
 * !craftRecipe("cobblestone"): craft the cobblestone each held rock kind makes (rotn-data's 4-rocks
 * recipes, cobble.js), from the kind with the most rocks, until `num` are made (G3 round 3 A).
 */
async function craftCobbleFromRocks(bot, num, ops) {
    const choices = cobbleChoices(bot);
    if (choices.length === 0) {
        const held = cobbleRocksHeld(bot).map(c => `${c.have} ${c.rock}`);
        return fail(bot, 'missing', `Cobblestone takes ${ROCKS_PER_COBBLE} rocks of one kind, and each kind makes its own cobblestone; `
            + `you have ${held.length ? held.join(', ') : 'no such rocks'}. Collect more with !collectBlocks("pyrotech:rock", 8).`, null, 'craftRecipe');
    }
    let made = 0;
    let noRoom = 0; // soak 18 S18c: kinds left out because their cobble would have nowhere to go
    const roomState = {}; // #696 round 2 review 5: one merge in this call (the loop's and craftByFill's)
    let noRoomCrafts = 0; // #688 review 3: the cobbles not made for want of a slot, for the partial line
    const craftOf = async (c, n) => {
        log(bot, `Cobblestone from your rocks: ${n} ${c.gives} (${ROCKS_PER_COBBLE} ${c.rock} each).`);
        // By the rock's own recipe (#233 review 1): bot.recipesFor could pick another recipe for the
        // same output (undergroundbiomes:regular_cobblestone turns 4 modded cobbles into vanilla).
        const before = countItem(bot, c.gives);
        const needs = { recipeId: c.recipeId, requiresTable: c.requiresTable, ready: true, inputs: [], how: `from your ${c.rock} rocks`, room: roomState };
        await craftByFill(bot, c.gives, n, needs, null, false, ops);
        return Math.max(0, countItem(bot, c.gives) - before);
    };
    // The rocks a craft can take: the inventory's own stacks (#688 review 2: never the off hand's).
    const stacksOf = (c) => (bot.inventory?.items?.() ?? []).filter(s => itemMatches(s, c.rock));
    const rocksOf = (c) => stacksOf(c).reduce((k, s) => k + s.count, 0);
    // #696 review 4: the crafts the rocks cannot make, counted before any craft (not any shortfall, such as a stop).
    const rocksShort = Math.max(0, num - choices.reduce((k, c) => k + Math.floor(rocksOf(c) / ROCKS_PER_COBBLE), 0));
    // #696 review 1: a craft of this kind that made fewer than asked while its cobble has no room left: those for want of a slot.
    const craftKind = async (c, n) => {
        const got = await craftOf(c, n);
        if (got < n && !resultHasRoom(bot, c.gives)) noRoomCrafts += n - got;
        return got;
    };
    for (const c of choices) {
        if (made >= num) break;
        let stacks = stacksOf(c);
        let held = stacks.reduce((k, s) => k + s.count, 0);
        let n = Math.min(num - made, Math.floor(held / ROCKS_PER_COBBLE));
        if (n <= 0) continue;
        // Soak 19 (B): no room for this cobble: a merge of two part stacks first (craft_room.freeSlotByMerge); #696 review
        // 5: only for a kind that has rocks for a craft. The stacks again after it.
        // #696 round 2 review 5: at most one merge in this call (roomState, also craftByFill's).
        if (!resultHasRoom(bot, c.gives) && !roomState.merged) {
            roomState.merged = true;
            if (await freeSlotByMerge(bot)) { stacks = stacksOf(c); held = rocksOf(c); }
        }
        // Soak 18 S18c (dl:2147): with the inventory full and no stack of this cobble with room, a craft frees the slot its
        // cobble goes into only if it empties one of this kind's stacks. #688 review 1: craftByFill crafts one at a time,
        // so one craft (n = 1), and only when the 4 rocks it takes must empty a stack: the rocks left are fewer than the
        // stacks (4 in one stack; 4 + 1; 2 + 2; never 8 in one, nor 5, nor 5 + 4). dl:2149's komatiite: 4 of 4.
        if (!resultHasRoom(bot, c.gives)) {
            if (!(held - ROCKS_PER_COBBLE < stacks.length)) { noRoom++; noRoomCrafts += n; continue; }
            made += await craftKind(c, 1);
            n -= 1;
            // Now a stack of this cobble has room: the rest of this kind as usual.
            if (n <= 0 || made >= num || !resultHasRoom(bot, c.gives)) { noRoomCrafts += Math.max(0, n); continue; }
        }
        made += await craftKind(c, n);
    }
    // #688 nit (after soak 19): "would empty none of its rock stacks" (split stacks: 5 + 4 empties neither for sure).
    if (made === 0 && noRoom > 0) {
        return fail(bot, 'no-room', `Could not craft cobblestone: your inventory is full (no free slot, no stack of that cobble with room), and a craft from `
            + `${noRoom === 1 ? 'your rock kind would empty none of its rock stacks' : `any of your ${noRoom} rock kinds would empty none of their rock stacks`}, so the cobble would be thrown on the ground. `
            + 'Free a slot first (!discard something you do not need), then craft again.', null, 'craftRecipe');
    }
    // #688 review 3: a partial result says why it stopped. #688 nits (after soak 19): "1 more needs"; and the crafts the
    // rocks could not make are said too (fewer than 4 rocks of one kind left).
    if (made > 0 && made < num) {
        const room = Math.min(noRoomCrafts, num - made);
        const rocks = Math.min(rocksShort, num - made - room);
        const more = (k) => `${k} more ${k === 1 ? 'needs' : 'need'}`;
        const parts = [];
        if (room > 0) parts.push(`${more(room)} a free slot first (your inventory is full): free a slot (!discard something you do not need), then craft again`);
        if (rocks > 0) {
            const held = cobbleRocksHeld(bot).filter(h => h.have > 0).map(h => `${h.have} ${h.rock}`);
            parts.push(`${more(rocks)} ${ROCKS_PER_COBBLE} rocks of one kind (you have ${held.length ? held.join(', ') : 'no rocks left'}): collect more with !collectBlocks("pyrotech:rock", 8)`);
        }
        if (parts.length) log(bot, `Made ${made} of ${num} cobblestone; ${parts.join('; ')}.`);
    }
    return made > 0;
}

export async function craftRecipe(bot, itemName, num=1, ops=CRAFT_TABLE_OPS) {
    /**
     * Attempt to craft the given item name from a recipe. May craft many items.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item name to craft.
     * @returns {Promise<boolean>} true if the recipe was crafted, false otherwise.
     * @example
     * await skills.craftRecipe(bot, "stick");
     **/
    // ops: how a table is placed and picked up (tests pass their own; CRAFT_TABLE_OPS below).
    // Soak 15 (N3): stacks a failed craft left in the 2x2 grid go back first, so the counts below see them (soak 15:
    // "you have no such rocks" while 19-43 rocks sat in the grid).
    const grid = await returnGrid(bot, 'before a craft').catch(() => null);
    if (grid?.moved?.length) log(bot, `${grid.moved.map(g => `${g.count} ${g.name}`).join(', ')} that were left in the crafting grid are back in your inventory.`);
    if (grid?.dropped?.length) log(bot, `${grid.dropped.map(g => `${g.count} ${g.name}`).join(', ')} that were left in the crafting grid were dropped on the ground (no room in your inventory): pick them up.`);
    // "cobblestone": the kind the bot's rocks make (G3 round 3 A: sedimentary rocks make chalk cobble).
    if (isGenericCobble(itemName)) return await craftCobbleFromRocks(bot, num, ops);
    // Soak 17 L4 (18:06:34): with no pickaxe the weapon is kept in the off hand (rearmWeapon), and a craft that needs it
    // (the stone axe for Crafting Tools) was refused: a craft takes only the inventory's stacks. An input only the off
    // hand holds is moved into the inventory first (the action's re-arm puts the weapon back after it).
    try {
        const off = inv.offHand(bot);
        const needs0 = off ? craftNeeds(bot, itemName) : null;
        if (needs0 && !needs0.ready && craftNeeds(bot, itemName, { offHand: true })?.ready) {
            const moved = await stowCarried(bot, (i) => i?.name === off.name, { resyncMs: 0 });
            if (moved.length) log(bot, `Took the ${off.name} from the off hand into the inventory for this craft.`);
        }
    } catch { /* the craft says what is missing */ }
    const run = currentRun(bot); // checked after each await (#225 review)
    let placedTable = false;
    // The variant to craft: "planks:1" asks for spruce planks; a bare "planks" any (B1b).
    // A null meta would let bot.recipesFor return oak planks for spruce.
    const craftMeta = mc.resolveName(itemName)?.meta ?? null;

    // getItemCraftingRecipes gives null for an item without recipes (#151 re-review).
    if ((mc.getItemCraftingRecipes(itemName)?.length ?? 0) == 0) {
        return fail(bot, 'no-recipe', `${itemName} is either not an item, or it does not have a crafting recipe!`, null, 'craftRecipe');
    }

    // get recipes that don't require a crafting table
    let recipes = bot.recipesFor(mc.getItemId(itemName), craftMeta, 1, null); 
    let craftingTable = null;
    const craftingTableRange = 16;
    placeTable: if (!recipes || recipes.length === 0) {
        recipes = bot.recipesFor(mc.getItemId(itemName), craftMeta, 1, true);
        if(!recipes || recipes.length === 0) break placeTable; //Don't bother going to the table if we don't have the required resources.

        // Look for crafting table
        craftingTable = world.getNearestBlock(bot, 'crafting_table', craftingTableRange);
        if (craftingTable === null){

            // Try to place crafting table
            let hasTable = world.getInventoryCounts(bot)['crafting_table'] > 0;
            if (hasTable) {
                // ops.place guards a missing free space and logs why it failed (#198 review).
                craftingTable = await ops.place(bot, itemName);
                if (!craftingTable) return false;
                placedTable = true;
                if (run.aborted) { await ops.pickUp(bot); return false; } // take the table back, then stop
                recipes = bot.recipesFor(mc.getItemId(itemName), craftMeta, 1, craftingTable);
            }
            else {
                return fail(bot, 'no-table', `Crafting ${itemName} requires a crafting table.`, null, 'craftRecipe');
            }
        }
        else {
            recipes = bot.recipesFor(mc.getItemId(itemName), craftMeta, 1, craftingTable);
        }
    }
    // From here a table placed above is picked up again however this ends, also when bot.craft
    // throws (#198 review); craftByFill takes that over when it is called.
    try {
    if (!recipes || recipes.length === 0) {
        // Say what is missing by RotN's recipes, judged by rotn-data's canFill (C1): slots are
        // independent, so mixed rocks are fine; cobblestone has one recipe per rock type.
        const needs = craftNeeds(bot, itemName);
        if (needs && !needs.ready)
            fail(bot, 'missing', missingText(itemName, needs), null, 'craftRecipe'); // #680 review 7: what to get first
        else if (needs) {
            // canFill says the items fit a RotN recipe, but bot.registry has no variant for this mix
            // (its variants are capped): craft from the bot's own stacks (C1).
            const placed = placedTable;
            placedTable = false; // craftByFill picks it up
            return await craftByFill(bot, itemName, num, needs, craftingTable, placed, ops, run);
        }
        else {
            // No RotN craft way: upstream's text from the registry recipes, guarded (#151 review).
            let first = null;
            try { first = mc.getItemCraftingRecipes(itemName)?.[0]?.[0] ?? null; } catch { first = null; }
            const requires = first ? ` It requires: ${Object.entries(first).map(([key, value]) => `${key}: ${value}`).join(', ')}.` : '';
            fail(bot, 'missing', `You do not have the resources to craft a ${itemName}.${requires}`, null, 'craftRecipe');
        }
        return false;
    }
    
    if (craftingTable) {
        // CX23 step 0 (14:46): a table up to 16 away was right-clicked after a walk that did not get
        // there; the server ignores that, and mineflayer waited 20 s for the window.
        const reach = await tableInReach(bot, craftingTable, itemName, ops, !placedTable);
        if (reach.placed) placedTable = true;
        if (run.aborted || !reach.table) return false; // the finally picks a placed table up
        craftingTable = reach.table;
    }

    const recipe = recipes[0];
    console.log('crafting...');
    //Check that the agent has sufficient items to use the recipe `num` times.
    const requiredIngredients = recipeIngredients(recipe); //Items required to use the recipe once, by variant.
    // Count each ingredient with countItem: "planks:0" only oak, "planks" every variant (#131 review).
    // #614 re-review nit 2: the inventory only: bot.craft takes no stack from the off hand.
    const inventory = Object.fromEntries(Object.keys(requiredIngredients).map(name => [name, countItem(bot, name, { offHand: false })]));
    const craftLimit = mc.calculateLimitingResource(inventory, requiredIngredients);
    
    // Soak 19 (B, 15:28:24-25, 15:28:41-42, 15:42:08-09: 13 dirt from piles thrown on the ground by the night routine):
    // only what the inventory takes is crafted. #696 review 1: by capacity, not room for one item (126 of 128 dirt and a
    // full inventory took 5 and threw 3): before each batch, the crafts whose whole result fits
    // (craft_room.resultCapacity, `per` = the recipe's result count); with none, a merge frees a slot, else one craft that
    // must empty an ingredient's stack, else none (craft_room.makeCraftRoom). The rest is said ("N more need a free slot
    // first"). Every caller: the model's !craftRecipe and the routine's (shelter.craftMore, burrow, escape).
    const count = Math.min(craftLimit.num, num);
    const per = Math.max(1, recipe.result?.count ?? 1);
    const resultMax = bot.registry?.items?.[recipe.result?.id]?.stackSize ?? 64;
    // #696 round 2 review 1: the room for the recipe's own result (its id and metadata), not for the asked name: room in
    // oak planks is none for spruce planks. Review 5: at most one merge per call (roomState).
    const resultRef = recipe.result?.id != null ? { id: recipe.result.id, metadata: recipe.result.metadata ?? 0 } : null;
    const roomState = {};
    const fits = () => Math.floor(resultCapacity(bot, itemName, resultMax, resultRef) / per);
    // Soak 18 S18c: a result the full inventory had no room for is thrown on the ground (#682 craftResultDropped).
    const beforeCount = countItem(bot, itemName);
    const watch = watchCraftDrops(bot);
    let crafted = null, made = 0;
    try {
        while (made < count) {
            let n = Math.min(count - made, fits());
            if (n < 1) {
                const room = await makeCraftRoom(bot, itemName, requiredIngredients, { per, max: resultMax, result: resultRef, state: roomState });
                if (room === 'none') break;
                n = room === 'one' ? 1 : Math.min(count - made, fits()); // 'one': it lands in the slot the craft empties
                if (n < 1) break;
            }
            crafted = await craftPausingAutoEat(bot, recipe, n, craftingTable);
            if (crafted.ended !== 'crafted') break;
            made += n;
        }
    } finally { watch.stop(); }
    // #696 round 3 nit 1: through fail(), so K1's [result] line and Recent failures have its code.
    if (!crafted && count < 1) return fail(bot, 'missing', `Not enough ${craftLimit.limitingResource} to craft ${num}, crafted 0. You now have ${countItem(bot, itemName)} ${itemName}.`, null, 'craftRecipe');
    if (!crafted) return fail(bot, 'no-room', `Could not craft ${itemName}: ${noRoomText(itemName)}.`, null, 'craftRecipe');
    // Soak 9: timed out or stopped; what happened is said (craftPausingAutoEat). The finally picks a placed table up.
    if (crafted.ended !== 'crafted') return (crafted.made ?? 0) + made > 0;
    if (countItem(bot, itemName) <= beforeCount) {
        const why = noRoomWhy(bot, itemName, watch.drops);
        if (why) return fail(bot, 'no-room', `Could not craft ${itemName}: ${why}.`, null, 'craftRecipe');
    }
    const noRoomLeft = count - made;
    const more = per === 1 ? `${noRoomLeft} more` : `${noRoomLeft} more craft${noRoomLeft === 1 ? '' : 's'} (${per} each)`;
    // #696 round 2 review 2: and the ingredients' shortfall, when there is one too.
    const short = num - count;
    const shortText = short > 0 ? ` Not enough ${craftLimit.limitingResource} for ${short} more.` : '';
    if (noRoomLeft > 0) log(bot, `Crafted ${made} of ${per === 1 ? num : `${num} crafts of`} ${itemName}; ${more} ${noRoomLeft === 1 ? 'needs' : 'need'} a free slot first (your inventory is full): free a slot (!discard something you do not need), then craft again.${shortText} You now have ${countItem(bot, itemName)} ${itemName}.`);
    else if(craftLimit.num<num) log(bot, `Not enough ${craftLimit.limitingResource} to craft ${num}, crafted ${craftLimit.num}. You now have ${countItem(bot, itemName)} ${itemName}.`);
    else log(bot, `Successfully crafted ${itemName}, you now have ${countItem(bot, itemName)} ${itemName}.`);
    } finally {
        if (placedTable) await ops.pickUp(bot);
    }

    //Equip any armor the bot may have crafted.
    //There is probablly a more efficient method than checking the entire inventory but this is all mineflayer-armor-manager provides. :P
    bot.armorManager.equipAll();

    return true;
}

/**
 * Round 17 K: craftRecipe's result for the command layer, {ok, code, why, where}; craftRecipe itself stays boolean
 * for its callers (the night routine, the escape's table chain, the collect route, burrow, shelter).
 * Soak 16 (dl16:627): bot.craft threw "missing ingredient" after the server rejected the grid clicks twice, and the
 * model read the raw stack as the table's fault. That one error becomes a result (server-rejected) that says what to
 * do; any other throw goes on as before.
 */
export async function craftRecipeResult(bot, itemName, num = 1, ops = CRAFT_TABLE_OPS) {
    try {
        return await resultOf(bot, () => craftRecipe(bot, itemName, num, ops), ['craftRecipe']);
    } catch (err) {
        if (!/missing ingredient/i.test(safeError(err))) throw err;
        const why = `The server refused the craft of ${itemName} (the inventory was out of step with it). `
            + 'Anything left in the crafting grid goes back to your inventory at the next craft: send the same craft again.';
        fail(bot, 'server-rejected', why, null, 'craftRecipe');
        return { ok: false, code: 'server-rejected', why, where: null };
    }
}

/**
 * Soak 9 (rotn-v0.1.15, 12:01): bot.craft for a stone pickaxe at the table never resolved; the
 * server had made it. The unstuck reflex (20 s at the table) tried to stop the craft, which ignored
 * the stop, and Mindcraft killed the process 10 s later. So a craft is bounded:
 * tableMs at a table, handMs in the inventory's 2x2 grid, plus perCraftMs for each further use of
 * the recipe (#571 review: 2 s, one shaped use is 8 to 12 confirmed clicks on a laggy Forge server);
 * pollMs: how often the stop is checked; abandonMs: how long a craft given up on may take to settle
 * (it can still click, or close the next craft's window); #574 review 1: over mineflayer's
 * WINDOW_TIMEOUT (5 s, inventory.js), so a craft stuck on an unconfirmed click has thrown by then
 * (a stop then returns within about 6.7 s, under Mindcraft's 10 s kill). A craft stuck in
 * once(windowOpen) (20 s, promise_utils) or a put-away's wait (20 s) is only logged when it settles,
 * not waited out. settleMs: how long the inventory may take to show what the server made after
 * the window is closed.
 */
export const CRAFT_LIMITS = { tableMs: 15_000, handMs: 10_000, perCraftMs: 2_000, pollMs: 100, abandonMs: 5_500, settleMs: 1_000 };

/**
 * Soak 9: in-place window work (a craft, a chest) is no being stuck: the unstuck reflex leaves the
 * bot alone while fn runs (bot.rotnStationary), only for the window part, never the walk there.
 * The flag is set back as it was, so a skill that set it already keeps it. #571 review 4: the flag
 * is a token of this call (truthy; unstuck reads it so), and it is set back only while it is still
 * that token: a late end never overwrites a flag a newer action set.
 * #574 review 2, known gaps: two calls that overlap without nesting (the first ends while the second
 * runs: the first leaves the second's token alone) end with the second setting back what it saved,
 * the first's token; and a skill that saves the flag while a token is set (pit.js, the tree fall in
 * collectBlock: wasStationary) puts that token back. Either can leave a stale truthy flag, which
 * holds the unstuck reflex off until the shelter writes false. A shared release helper (a count, or
 * tokens all round) would close both.
 */
export async function stationaryWhile(bot, fn) {
    const was = bot.rotnStationary;
    const mine = { stationaryWhile: true };
    bot.rotnStationary = mine;
    try {
        return await fn();
    } finally {
        if (bot.rotnStationary === mine) bot.rotnStationary = was ?? false;
    }
}

/**
 * bot.craft with mineflayer-auto-eat paused: it clicks the inventory too, and an eat in the middle of
 * a craft got a click rejected in net-forge's offline test (Request 2 answer). It is enabled again
 * afterwards only if it was on before. An eat already under way is given up to `eatWaitMs` to finish;
 * #577 review 1: a stop ends that wait, and a craft is not started once a stop has come.
 * Soak 9: bounded by CRAFT_LIMITS and ended by a stop (bot.interrupt_code, or the command's limit);
 * either way the open window is closed and the result is counted before and after, and what
 * happened is said (crafted anyway, or not crafted). bot.rotnStationary is set while it runs.
 * Returns { ended: 'crafted' | 'timeout' | 'interrupted', made } (made: result items gained, or
 * null when the recipe names no result); a craft that fails throws, as bot.craft does.
 */
export async function craftPausingAutoEat(bot, recipe, count, table, eatWaitMs = 3000, limits = CRAFT_LIMITS) {
    const autoEat = bot.autoEat;
    const wasOn = !!autoEat && typeof autoEat.disable === 'function' && !autoEat.disabled;
    if (wasOn) autoEat.disable();
    try {
        return await stationaryWhile(bot, async () => {
            const run = currentRun(bot);
            const stopped = () => !!bot.interrupt_code || run.aborted;
            for (let waited = 0; autoEat?.isEating && waited < eatWaitMs && !stopped(); waited += limits.pollMs)
                await new Promise(resolve => setTimeout(resolve, limits.pollMs));
            return await boundedCraft(bot, recipe, count, table, limits);
        });
    } finally {
        if (wasOn) autoEat.enable?.();
    }
}

/** bot.craft within CRAFT_LIMITS, ended by a stop (craftPausingAutoEat). */
async function boundedCraft(bot, recipe, count, table, limits) {
    const resultId = recipe?.result?.id;
    const have = () => (Number.isInteger(resultId) && typeof bot.inventory?.items === 'function'
        ? bot.inventory.items().filter(i => i.type === resultId).reduce((n, i) => n + i.count, 0) : null);
    const before = have();
    const run = currentRun(bot);
    const name = (Number.isInteger(resultId) && bot.registry?.items?.[resultId]?.name) || 'the item';
    if (bot.interrupt_code || run.aborted) { // #577 review 1: a stop before the craft: none started
        log(bot, `The craft of ${name} was stopped before it started; nothing crafted.`);
        console.log('[craft] stopped before bot.craft was called');
        return { ended: 'interrupted', made: before === null ? null : 0 };
    }
    const ms = (table ? limits.tableMs : limits.handMs) + limits.perCraftMs * Math.max(0, (count ?? 1) - 1);
    let settled = false, failure = null, abandonedAt = null;
    // Handled here, so a craft that settles after it was given up never rejects unhandled; once given
    // up, its settling is logged (#571 review 1), however late.
    const done = (err) => {
        settled = true;
        failure = err;
        if (abandonedAt !== null) console.log(`[craft] the abandoned craft settled after ${Date.now() - abandonedAt} ms${err ? ` (it threw: ${safeError(err)})` : ''}`);
    };
    const craft = Promise.resolve().then(() => bot.craft(recipe, count, table))
        .then(() => done(null), (err) => done(err ?? new Error('the craft failed')));
    const start = Date.now();
    let ended = null;
    for (;;) {
        await Promise.race([craft, new Promise(resolve => setTimeout(resolve, limits.pollMs))]);
        if (settled) break;
        if (bot.interrupt_code || run.aborted) { ended = 'interrupted'; break; }
        if (Date.now() - start >= ms) { ended = 'timeout'; break; }
    }
    if (settled) {
        // Soak 9: which part stuck shows in the journal (this line, then the table pickup's).
        console.log(`[craft] bot.craft returned after ${Date.now() - start} ms${failure ? ` (it threw: ${safeError(failure)})` : ''}`);
        if (failure) throw failure;
        const after = have();
        return { ended: 'crafted', made: before === null ? null : Math.max(0, after - before) };
    }
    // Given up. mineflayer's craft keeps the table's window between its crafts (windowCraftingTable)
    // and lets it go only when a craft ends, so the next table craft would click in this one; a craft
    // of 0 runs no craft, then closes that window and lets it go (mineflayer 4.33.0 craft.js).
    abandonedAt = Date.now();
    if (table) {
        const reset = Promise.resolve().then(() => bot.craft(recipe, 0, table)).catch(() => {});
        await Promise.race([reset, new Promise(resolve => setTimeout(resolve, limits.pollMs))]);
    }
    // Then whatever is still open (a window that opened late).
    try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch { /* best effort */ }
    // #571 review 1: the craft given up on still runs, and can click, or close the next craft's window
    // when it ends (mineflayer closes windowCraftingTable then): with its window closed, it gets
    // abandonMs to settle before this returns. Then the count. #574 review 1: one stuck in
    // once(windowOpen) (20 s) can still end later; that is logged from its handler, not prevented.
    await Promise.race([craft, new Promise(resolve => setTimeout(resolve, limits.abandonMs))]);
    if (!settled) console.log(`[craft] the abandoned craft did not settle within ${limits.abandonMs} ms; going on`);
    for (let waited = 0; before !== null && have() <= before && waited < limits.settleMs; waited += limits.pollMs)
        await new Promise(resolve => setTimeout(resolve, limits.pollMs));
    const now = have();
    const made = before === null ? null : Math.max(0, now - before);
    const what = ended === 'timeout'
        ? `The craft of ${name} did not finish within ${secsText(ms)} (timed out)`
        : `The craft of ${name} was stopped before it finished`;
    const where = table ? 'the crafting table' : 'the inventory';
    const result = made === null ? 'whether it was made is unknown'
        : made > 0 ? `crafted anyway: you now have ${now} ${name}` : `not crafted: you have ${now} ${name}`;
    log(bot, `${what}; closed ${where}; ${result}.`);
    console.log(`[craft] ${ended} after ${Date.now() - start} ms (limit ${ms} ms): ${name} ${made === null ? '?' : made > 0 ? `+${made}` : 'none'}`);
    return { ended, made };
}

/** How long a crafting table's block update may come late before it counts as not placed. */
export const TABLE_LATE_UPDATE_MS = 1200;

/** Round 17 K (dl17:823, 901): a cell where a table placement just failed is left out for avoidMs; the next free cell is taken. */
export const TABLE_PLACE = { avoidMs: 2 * 60_000 };

/** Place a crafting table near the bot for a craft: the table block, or null (logged, with its code). */
export async function placeTableNear(bot, itemName, lateMs = TABLE_LATE_UPDATE_MS, now = Date.now) {
    // Soak 17 (dl17:823, 901): "Failed to place crafting_table at (-8, 70, -3)" twice, the same cell both times.
    const failed = (bot.rotnTableFails ?? []).filter(f => now() - f.at < TABLE_PLACE.avoidMs);
    bot.rotnTableFails = failed;
    const avoided = (p) => failed.some(f => f.x === p.x && f.y === p.y && f.z === p.z);
    const pos = world.getNearestFreeSpace(bot, 1, 6, failed.length ? avoided : null);
    if (!pos) {
        fail(bot, 'no-space', `Could not place a crafting table to craft ${itemName}: no free space nearby`
            + `${failed.length ? ` (left out: ${failed.length === 1 ? 'the cell' : `${failed.length} cells`} where a placement just failed)` : ''}.`, null, 'craftRecipe');
        return null;
    }
    const placed = await resultOf(bot, () => placeBlock(bot, 'crafting_table', pos.x, pos.y, pos.z), ['placeBlock']);
    let table = world.getNearestBlock(bot, 'crafting_table', 16);
    if (!table) {
        // The block update can come late (P1: up to 1158 ms), and placeBlock then reports a failure
        // although the table stands: look again, so it is used and picked up, not left behind.
        await new Promise(resolve => setTimeout(resolve, lateMs));
        table = world.getNearestBlock(bot, 'crafting_table', 16);
    }
    if (!table) {
        bot.rotnTableFails = [...failed, { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), at: now() }];
        // placeBlock's own line is already said; its reason only (dl17:823 said no reason at all).
        const reason = placed.ok ? 'it did not appear there'
            : (placed.why ?? 'the place failed').replace(/^Failed to place \S+ at \([^)]*\):\s*/, '').replace(/\.$/, '');
        fail(bot, 'table-not-placed', `Could not place a crafting table to craft ${itemName} at ${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)} (${reason}); `
            + `the next try takes another cell for ${TABLE_PLACE.avoidMs / 60_000} min.`, pos, 'craftRecipe');
    }
    return table;
}

/**
 * Soak 9 (net-forge's analysis): the craft's finally picked its table up through collectBlock, and
 * mineflayer-collectblock's wait for the drop has no bound; the action never ended. The pickup gets
 * this long; then the collect is cancelled and the table is left where it is (said).
 */
export const TABLE_PICKUP_MS = 10_000;

/** Pick up a crafting table the bot placed for a craft, within ms; a failure is logged, never thrown. */
async function pickUpTable(bot, ms = TABLE_PICKUP_MS) {
    const start = Date.now();
    console.log('[craft] picking the crafting table up again');
    try {
        // The collect itself bounded too: given up here, it must not go on in the background.
        const limits = { ...COLLECT_LIMITS, blockMs: ms, totalMs: ms };
        const res = await within(bot, collectBlock(bot, 'crafting_table', 1, null, 64, limits), ms, () => cancelCollect(bot));
        if (res === TIMED_OUT) {
            log(bot, bot.interrupt_code ? 'Stopped while picking up the crafting table; it is left where it is.'
                : `Could not pick up the crafting table within ${secsText(ms)}; it is left where it is.`);
        }
        console.log(`[craft] the table pickup ${res === TIMED_OUT ? 'was given up' : 'ended'} after ${Date.now() - start} ms`);
    } catch (err) {
        log(bot, `Could not pick up the crafting table again (${safeError(err)}).`);
    }
}

/** Stop a collect under way: mineflayer-collectblock's task, a dig, a walk (best effort). */
function cancelCollect(bot) {
    try { Promise.resolve(bot.collectBlock?.cancelTask?.()).catch(() => {}); } catch { /* best effort */ }
    try { bot.stopDigging?.(); } catch { /* best effort */ }
    stopWalking(bot);
}

/** The walk to the nearest crafting table for a craft; its result is judged by tableInReach. */
const walkToTable = (bot) => goToNearestBlock(bot, 'crafting_table', 4, 16);

/** How craftRecipe and craftByFill place, pick up and walk to a table (tests pass their own). */
export const CRAFT_TABLE_OPS = { place: placeTableNear, pickUp: pickUpTable, walk: walkToTable };

/**
 * How near a crafting table must be to open it. The server ignores a right-click from much farther
 * (about 8 blocks), and mineflayer then waits 20 s for a window that never opens (CX23 step 0,
 * 14:46: craftRecipe took a table up to 16 away and crafted although the walk had not got there).
 */
export const TABLE_REACH = 4.5;

/**
 * A crafting table within TABLE_REACH for a craft: `table` itself, or after the walk (ops.walk) the
 * nearest one within reach. When the walk did not get there: with `mayPlace` and a table held, one
 * is placed near (ops.place); else nothing is opened and the bot says why. Returns
 * {table: the table to use or null, placed: whether a table was placed here}.
 */
async function tableInReach(bot, table, itemName, ops, mayPlace) {
    const near = (t) => !!t?.position && bot.entity.position.distanceTo(t.position) <= TABLE_REACH;
    if (near(table)) return { table, placed: false };
    try { await (ops.walk ?? walkToTable)(bot); } catch (err) { log(bot, `The walk to the crafting table failed (${safeError(err)}).`); }
    const nearest = world.getNearestBlock(bot, 'crafting_table', 16);
    if (near(nearest)) return { table: nearest, placed: false };
    if (near(table)) return { table, placed: false };
    const p = table.position;
    const far = `the crafting table at ${p.x}, ${p.y}, ${p.z} (${bot.entity.position.distanceTo(p).toFixed(1)} blocks away; it opens from ${TABLE_REACH} at most)`;
    if (mayPlace && countItem(bot, 'crafting_table') > 0) {
        log(bot, `Could not get within reach of ${far}; placing your crafting table here instead.`);
        const mine = await ops.place(bot, itemName);
        if (near(mine)) return { table: mine, placed: true };
        if (mine) log(bot, `The crafting table placed for ${itemName} is out of reach too; not crafting.`);
        return { table: null, placed: !!mine };
    }
    log(bot, `Could not get within reach of ${far}, so ${itemName} was not crafted. Walk nearer to it, or carry a crafting table.`);
    return { table: null, placed: false };
}

/**
 * Craft by rotn-data's recipe with the stacks canFill assigns (C1): for a mix of kinds (1 igneous and
 * 2 metamorphic rocks for a stone pickaxe) that bot.registry's capped variants leave out. One craft at
 * a time, judged afresh each time, at a crafting table when the recipe needs one.
 * `table` and `placed` carry a table craftRecipe already found or placed, so it is not placed twice.
 * A craft counts only when the item's count in the inventory grew; the loop stops when it did not.
 * A table placed here or by craftRecipe is picked up again, also when bot.craft throws (#194 review).
 * @returns {Promise<boolean>} true if at least one was crafted.
 */
export async function craftByFill(bot, itemName, num, needs, table = null, placed = false, ops = CRAFT_TABLE_OPS, run = currentRun(bot)) {
    const roomState = needs?.room ?? {}; // #696 round 2 review 5: one merge per craft call (the cobble path passes its own)
    if (!needs.recipeId) {
        if (placed) await ops.pickUp(bot);
        log(bot, `Could not craft ${itemName}: rotn-data names no recipe for these items. ${describeNeeds(itemName, needs)}`.trimEnd());
        return false;
    }
    let made = 0;
    let why = null;
    let whyCode = 'failed';
    try {
        if (!needs.requiresTable) {
            if (placed) await ops.pickUp(bot);
            table = null;
            placed = false;
        }
        else {
            table ??= world.getNearestBlock(bot, 'crafting_table', 16);
            if (!table) {
                if (countItem(bot, 'crafting_table') < 1) {
                    log(bot, `Crafting ${itemName} requires a crafting table.`);
                    return false;
                }
                table = await ops.place(bot, itemName);
                placed = !!table;
                if (!table) return false;
            }
            if (run.aborted) return false; // the finally picks a placed table up
            const reach = await tableInReach(bot, table, itemName, ops, !placed);
            if (reach.placed) placed = true;
            if (run.aborted || !reach.table) return false; // the finally picks a placed table up
            table = reach.table;
        }
        const { Recipe } = prismarineRecipe(bot.registry);
        while (made < num && !bot.interrupt_code && !run.aborted) {
            const fill = fillNow(bot, needs.recipeId);
            if (!fill?.ok) { why = made === 0 ? 'the items no longer fit the recipe' : null; break; }
            let recipe;
            try {
                recipe = new Recipe(filledRecipe(bot.registry, needs.recipeId, fill.assignment));
            } catch (err) {
                why = err.message;
                break;
            }
            // Soak 19 (B): no room for the result: a merge, else one craft that must empty a stack, else none (makeCraftRoom).
            // #696 review 1: room for this craft's whole result (a fill recipe may give 4), by capacity.
            const per = Math.max(1, recipe.result?.count ?? 1);
            const max = bot.registry?.items?.[recipe.result?.id]?.stackSize ?? 64;
            // #696 round 2 review 1, 5: the recipe's own result; one merge per call (needs.room: the caller's, else this call's).
            const result = recipe.result?.id != null ? { id: recipe.result.id, metadata: recipe.result.metadata ?? 0 } : null;
            if (resultCapacity(bot, itemName, max, result) < per && await makeCraftRoom(bot, itemName, recipeIngredients(recipe), { per, max, result, state: roomState }) === 'none') {
                why = noRoomText(itemName);
                whyCode = 'no-room';
                break;
            }
            const before = countItem(bot, itemName);
            let crafted;
            const watch = watchCraftDrops(bot); // soak 18 S18c: a result thrown for want of room (#682)
            try {
                crafted = await craftPausingAutoEat(bot, recipe, 1, table);
            } catch (err) {
                why = `the craft failed (${safeError(err)})`;
                // Soak 15 (N3): what the guard returned from the 2x2 grid after the failure, for the model.
                const back = bot.rotnGridReturned;
                if (back && Date.now() - back.at < 5000 && back.moved?.length) why += `; ${back.moved.map(g => `${g.count} ${g.name}`).join(', ')} left in the crafting grid are back in your inventory: try again`;
                if (back && Date.now() - back.at < 5000 && back.dropped?.length) why += `; ${back.dropped.map(g => `${g.count} ${g.name}`).join(', ')} left in the crafting grid were dropped on the ground (no room): pick them up`;
                break;
            } finally {
                watch.stop();
            }
            if (crafted.ended !== 'crafted') { // soak 9: timed out or stopped (said)
                if (countItem(bot, itemName) > before) made++;
                why = crafted.ended === 'timeout' ? 'the craft timed out' : 'stopped';
                break;
            }
            if (countItem(bot, itemName) <= before) {
                // Soak 18 S18c (dl:2147): the full inventory, said; else as before.
                const room = noRoomWhy(bot, itemName, watch.drops);
                if (room) whyCode = 'no-room';
                why = room ?? `the craft gave no ${itemName}`;
                break;
            }
            made++;
        }
    } finally {
        if (placed) await ops.pickUp(bot);
    }
    if (made === 0) return fail(bot, whyCode, `Could not craft ${itemName}: ${why ?? 'nothing was crafted'}. ${describeNeeds(itemName, needs)}`.trimEnd(), null, 'craftRecipe');
    // needs.how: where the items came from ("from your pyrotech:rock:0 rocks"); C1's default (#234 nit).
    const how = needs.how ?? 'from mixed items';
    if (made < num) log(bot, `Crafted ${made} of ${num} ${itemName} ${how}; ${why ?? 'not enough for more'}. You now have ${countItem(bot, itemName)} ${itemName}.`);
    else log(bot, `Successfully crafted ${itemName} ${how}, you now have ${countItem(bot, itemName)} ${itemName}.`);
    bot.armorManager?.equipAll();
    return true;
}

export async function wait(bot, milliseconds) {
    /**
     * Waits for the given number of milliseconds.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} milliseconds, the number of milliseconds to wait.
     * @returns {Promise<boolean>} true if the wait was successful, false otherwise.
     * @example
     * await skills.wait(bot, 1000);
     **/
    // setTimeout is disabled to prevent unawaited code, so this is a safe alternative that enables interrupts
    let timeLeft = milliseconds;
    let startTime = Date.now();
    
    while (timeLeft > 0) {
        if (bot.interrupt_code) return false;
        
        let waitTime = Math.min(2000, timeLeft);
        await new Promise(resolve => setTimeout(resolve, waitTime));
        
        let elapsed = Date.now() - startTime;
        timeLeft = milliseconds - elapsed;
    }
    return true;
}

export async function smeltItem(bot, itemName, num=1, ops=FURNACE_OPS) {
    /**
     * Puts 1 coal in furnace and smelts the given item name, waits until the furnace runs out of fuel or input items.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item name to smelt. Ores must contain "raw" like raw_iron.
     * @param {number} num, the number of items to smelt. Defaults to 1.
     * @returns {Promise<boolean>} true if the item was smelted, false otherwise. Fail
     * @example
     * await skills.smeltItem(bot, "raw_iron");
     * await skills.smeltItem(bot, "beef");
     **/
    const run = currentRun(bot); // first: a limit during the walk must stop it too (#225 review)

    // isSmeltable checks bare names; "sand:0" from !inventory is sand (#131 re-review).
    if (!mc.isSmeltable(parseName(itemName)?.name ?? itemName)) {
        log(bot, `Cannot smelt ${itemName}. Hint: make sure you are smelting the 'raw' item.`);
        return false;
    }

    let placedFurnace = false;
    let placedAt = null;
    let furnaceBlock = undefined;
    const furnaceRange = 16;
    // A furnace this skill placed is picked up again however it ends (#225 nit: an aborted run left
    // it; after smelting it is often lit_furnace, which collectBlock(bot, 'furnace') does not match).
    const putAway = async () => {
        if (!placedFurnace) return;
        placedFurnace = false;
        await ops.pickUp(bot, placedAt);
    };
    furnaceBlock = world.getNearestBlock(bot, names112.FURNACE_BLOCKS, furnaceRange);
    if (!furnaceBlock){
        // Try to place furnace
        let hasFurnace = world.getInventoryCounts(bot)['furnace'] > 0;
        if (hasFurnace) {
            furnaceBlock = await ops.place(bot, furnaceRange);
            if (furnaceBlock) { placedFurnace = true; placedAt = furnaceBlock.position.clone ? furnaceBlock.position.clone() : furnaceBlock.position; }
            else log(bot, 'Could not place your furnace.');
            if (run.aborted) { await putAway(); return false; }
        }
    }
    if (!furnaceBlock){
        log(bot, `There is no furnace nearby and you have no furnace.`)
        return false;
    }
    if (bot.entity.position.distanceTo(furnaceBlock.position) > 4) {
        await goToNearestBlock(bot, names112.FURNACE_BLOCKS, 4, furnaceRange);
        if (run.aborted) { await putAway(); return false; }
    }
    bot.modes.pause('unstuck');
    await bot.lookAt(furnaceBlock.position);
    if (run.aborted) { await putAway(); return false; }

    console.log('smelting...');
    const furnace = await bot.openFurnace(furnaceBlock);
    if (run.aborted) { closeQuietly(bot, furnace); await putAway(); return false; }
    // check if the furnace is already smelting something
    let input_item = furnace.inputItem();
    if (input_item && input_item.type !== mc.getItemId(itemName) && input_item.count > 0) {
        // TODO: check if furnace is currently burning fuel. furnace.fuel is always null, I think there is a bug.
        // This only checks if the furnace has an input item, but it may not be smelting it and should be cleared.
        log(bot, `The furnace is currently smelting ${mc.getItemName(input_item.type)}.`);
        await putAway();
        return false;
    }
    // check if the bot has enough items to smelt
    if (countItem(bot, itemName) < num) { // "log" counts every log; "log:1" spruce only (B1b)
        log(bot, `You do not have enough ${itemName} to smelt.`);
        await putAway();
        return false;
    }

    // fuel the furnace
    if (!furnace.fuelItem()) {
        let fuel = mc.getSmeltingFuel(bot);
        if (!fuel) {
            log(bot, `You have no fuel to smelt ${itemName}, you need coal, charcoal, or wood.`);
            await putAway();
            return false;
        }
        log(bot, `Using ${fuel.name} as fuel.`);

        const put_fuel = Math.ceil(num / mc.getFuelSmeltOutput(fuel.name));

        if (fuel.count < put_fuel) {
            log(bot, `You don't have enough ${fuel.name} to smelt ${num} ${itemName}; you need ${put_fuel}.`);
            await putAway();
            return false;
        }
        await furnace.putFuel(fuel.type, null, put_fuel);
        log(bot, `Added ${put_fuel} ${mc.getItemName(fuel.type)} to furnace fuel.`);
        console.log(`Added ${put_fuel} ${mc.getItemName(fuel.type)} to furnace fuel.`)
    }
    // put the items in the furnace
    await furnace.putInput(mc.getItemId(itemName), parseName(itemName)?.meta ?? null, num);
    // wait for the items to smelt
    let total = 0;
    let smelted_item = null;
    await new Promise(resolve => setTimeout(resolve, 200));
    let last_collected = Date.now();
    while (total < num) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (furnace.outputItem()) {
            smelted_item = await furnace.takeOutput();
            if (smelted_item) {
                total += smelted_item.count;
                last_collected = Date.now();
            }
        }
        if (Date.now() - last_collected > 11000) {
            break; // if nothing has been collected in 11 seconds, stop
        }
        if (bot.interrupt_code || run.aborted) {
            break;
        }
    }
    // take all remaining in input/fuel slots
    if (furnace.inputItem()) {
        await furnace.takeInput();
    }
    if (furnace.fuelItem()) {
        await furnace.takeFuel();
    }

    await bot.closeWindow(furnace);

    await putAway();
    if (total === 0) {
        log(bot, `Failed to smelt ${itemName}.`);
        return false;
    }
    if (total < num) {
        log(bot, `Only smelted ${total} ${mc.getItemName(smelted_item.type)}.`);
        return false;
    }
    log(bot, `Successfully smelted ${itemName}, got ${total} ${mc.getItemName(smelted_item.type)}.`);
    return true;
}

/**
 * Place the furnace from the inventory on the nearest free space. Its own furnace, or null: the
 * placement must succeed and a furnace must stand at that position. Never the nearest furnace,
 * which could be someone else's that smeltItem would then pick up (#238 review 2).
 */
export async function placeFurnaceNear(bot, range, { place = placeBlock, freeSpace = world.getNearestFreeSpace } = {}) {
    const pos = freeSpace(bot, 1, range);
    if (!pos) return null;
    // The place must be air before placing (#247 review 3), so a furnace there afterwards is ours.
    if (bot.blockAt(pos)?.name !== 'air') return null;
    // placeBlock can report a failure (or throw) although the server placed it (#238 nit 1): what
    // stands at pos decides. pos was air, so a furnace there is this one, never someone else's.
    try { await place(bot, 'furnace', pos.x, pos.y, pos.z); }
    catch (err) { log(bot, `Placing the furnace failed (${safeError(err)}).`); }
    const b = bot.blockAt(pos);
    return b && names112.isFurnace(b.name) ? b : null;
}

/** Pick up a furnace at pos (lit or not): break it with the right tool, then take the drop. */
export async function pickUpFurnaceAt(bot, pos) {
    const b = pos ? bot.blockAt(pos) : null;
    if (!b || !names112.isFurnace(b.name)) return false;
    try {
        if (!await breakBlockAt(bot, pos.x, pos.y, pos.z)) return false;
        await pickupNearbyItems(bot);
        return true;
    } catch (err) {
        log(bot, `Could not pick the furnace up again (${safeError(err)}).`);
        return false;
    }
}

/** How smeltItem places and picks up its own furnace (tests pass their own). */
export const FURNACE_OPS = { place: placeFurnaceNear, pickUp: pickUpFurnaceAt };

export async function clearNearestFurnace(bot) {
    /**
     * Clears the nearest furnace of all items.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the furnace was cleared, false otherwise.
     * @example
     * await skills.clearNearestFurnace(bot);
     **/
    const run = currentRun(bot); // first: a limit during the walk must stop it too (#225 review)
    let furnaceBlock = world.getNearestBlock(bot, names112.FURNACE_BLOCKS, 32);
    if (!furnaceBlock) {
        log(bot, `No furnace nearby to clear.`);
        return false;
    }
    if (bot.entity.position.distanceTo(furnaceBlock.position) > 4) {
        await goToNearestBlock(bot, names112.FURNACE_BLOCKS, 4, 32);
        if (run.aborted) return false;
    }

    // Soak 9: the window part is in-place work, never "stuck" (stationaryWhile).
    return await stationaryWhile(bot, async () => {
        console.log('clearing furnace...');
        const furnace = await bot.openFurnace(furnaceBlock);
        if (run.aborted) { closeQuietly(bot, furnace); return false; }
        console.log('opened furnace...')
        // take the items out of the furnace
        let smelted_item, intput_item, fuel_item;
        if (furnace.outputItem())
            smelted_item = await furnace.takeOutput();
        if (furnace.inputItem())
            intput_item = await furnace.takeInput();
        if (furnace.fuelItem())
            fuel_item = await furnace.takeFuel();
        console.log(smelted_item, intput_item, fuel_item)
        let smelted_name = smelted_item ? `${smelted_item.count} ${smelted_item.name}` : `0 smelted items`;
        let input_name = intput_item ? `${intput_item.count} ${intput_item.name}` : `0 input items`;
        let fuel_name = fuel_item ? `${fuel_item.count} ${fuel_item.name}` : `0 fuel items`;
        log(bot, `Cleared furnace, received ${smelted_name}, ${input_name}, and ${fuel_name}.`);
        return true;
    });
}


export async function attackNearest(bot, mobType, kill=true) {
    /**
     * Attack mob of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} mobType, the type of mob to attack.
     * @param {boolean} kill, whether or not to continue attacking until the mob is dead. Defaults to true.
     * @returns {Promise<boolean>} true if the mob was attacked, false if the mob type was not found.
     * @example
     * await skills.attackNearest(bot, "zombie", true);
     **/
    bot.modes.pause('cowardice');
    // #424 review: self_preservation is never paused, not even for a water mob (squid, fish): the
    // pause lasted the whole action, so the model's !attack("squid") turned off the drowning, fire
    // and lava escapes. The bot fights from where it can; drowning still pulls it up.
    const all = world.getNearbyEntities(bot, 24).filter(entity => entity.name === mobType);
    const mob = all.find(entity => !isUnreachable(bot, entity));
    if (mob) {
        return await attackEntity(bot, mob, kill);
    }
    if (all.length) return fail(bot, 'unreachable', `Not attacking ${mobType}: the ones near could not be reached in the last ${ATTACK_PROGRESS.skipMs / 60_000} min. Try another one, another place, or !forage.`, null, 'attack');
    fail(bot, 'none', 'Could not find any '+mobType+' to attack.', null, 'attack');
    return false;
}

/**
 * Soak 5: an attack chase that gets no closer (by a block) and lands no hit for stallMs gives up;
 * that entity is left alone for skipMs (isUnreachable). tickMs: how often the chase is checked.
 */
export const ATTACK_PROGRESS = { stallMs: 10_000, skipMs: UNREACHABLE.skipMs, tickMs: 1000 };
/**
 * (g), net-forge #541: attackEntity's one hit walks to within `near` blocks of a mob farther than
 * `approach` (Better Combat sends nothing past 4.0 blocks eye to hitbox, 3.5 without a weapon), and
 * walks closer once more (`again`) when the hit comes back 'reach' or 'sight'.
 */
export const ATTACK_HIT = { approach: 3, near: 2, again: 1 };
/**
 * (g): defendSelf's fight ends when the mob it attacks takes no hurt (entityHurt or a drop in its
 * health) and the bot gets no closer by a block for stallMs: mineflayer-pvp ignores bot.attack's
 * result, and with Better Combat a mob in reach but out of sight gets nothing (net-forge #541).
 */
export const DEFEND_PROGRESS = { stallMs: 10_000, hitMs: 700, swingLineMs: 1000 };
// Soak 12 (D1, 14:45:53-14:46:17): a fight in the open ran 24 s with no hit on a zombie burning in the
// morning sun: every sun hurt counted as progress. Now only a hurt (or a health drop) within hitMs of a
// hit the bot sent counts. (D2): its swings are journaled like the shelter fight's, at most one line
// every swingLineMs.
// markUnreachable and isUnreachable live in threats.js since soak 6 (threatPlan uses them).
export { markUnreachable, isUnreachable };

/** Round 17 K2: attackNearest's and attackEntity's results, {ok, code, why, where}, for !attack; both stay boolean. */
export function attackNearestResult(bot, mobType, kill = true) {
    return resultOf(bot, () => attackNearest(bot, mobType, kill), ['attack']);
}
export function attackEntityResult(bot, entity, kill = true, opts = {}) {
    return resultOf(bot, () => attackEntity(bot, entity, kill, opts), ['attack']);
}

export async function attackEntity(bot, entity, kill=true, opts = {}) {
    // Soak 11 (A3): the weapon back in the off hand after the attack, whichever way it ends; a caller
    // that hits again soon (avoidEnemies' cornered hits) passes rearm false and rearms at its own end.
    try { return await attackEntityOnce(bot, entity, kill, opts); } finally { if (opts.rearm !== false) { try { await rearmWeapon(bot); } catch { /* best effort */ } } }
}

async function attackEntityOnce(bot, entity, kill=true, { approach = true, stillAllowed = null } = {}) {
    /**
     * Attack mob of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Entity} entity, the entity to attack.
     * @param {{approach?: boolean}} opts kill false: walk to the mob first (ATTACK_HIT); avoidEnemies'
     *   cornered hit passes false (it is getting away, not closer).
     * @returns {Promise<boolean>} true if the entity was attacked (kill false: the one hit went out), false if interrupted or not sent
     * @example
     * await skills.attackEntity(bot, entity);
     **/

    let pos = entity.position;
    // Soak 16 (the hog, 22:00:27): its pork was picked up at once (the bot stood over it), before the drop watch saw an
    // item, and the line said "no drop seen". What came in since the attack began counts too.
    let sinceStart = killCounts(bot); // #652 review 6: taken again each round, so it is from just before the kill
    // Soak 16 death 2: the target this skill names, for the guard on bot.attack (hands.installAttackGuard).
    bot.rotnAttackTarget = { id: entity?.id, by: kill ? 'attack (pvp)' : 'attack (one hit)', at: Date.now() };
    await equipHighestAttack(bot)
    logWeapon(bot, 'attack'); // soak 7 (c)

    if (!kill) {
        // (g), net-forge #541: Better Combat's attack sends nothing past its reach (4.0 blocks eye to
        // hitbox, 3.5 without a weapon): walk to within ATTACK_HIT.near first (it walked only past 5).
        const closeIn = async (near) => {
            console.log('moving to mob...');
            await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z, near);
        };
        if (approach && bot.entity.position.distanceTo(pos) > ATTACK_HIT.approach) await closeIn(ATTACK_HIT.near);
        console.log('attacking mob...')
        // (f), #521: Better Combat's path may wait for its cooldown; a newer call (another reflex's
        // hit) replaces this one, and the end of the connection leaves it unsent. Whether it went out.
        let r = await bot.attack(entity);
        if (approach && !attackSent(r) && BLOCKED_REASONS[r?.reason] && !bot.interrupt_code) {
            // (g): past its reach or out of sight: walk closer once more, and hit again.
            await closeIn(ATTACK_HIT.again);
            r = await bot.attack(entity);
        }
        if (!attackSent(r)) {
            log(bot, `The hit on the ${entity.name} was not sent (${r?.reason ?? 'unknown'}).`);
            return false;
        }
        return true;
    }
    else {
        bot.pvp.attack(entity);
        // Soak 5 (00:21-00:31): !attack on a sow it could not reach ran ~50 s each time until the
        // unstuck reflex ended it, 8 times. Now: no closer by a block and no hit for stallMs, and
        // it gives up on that animal, which is left alone for skipMs.
        let best = bot.entity.position.distanceTo(entity.position);
        let health = healthOf(entity);
        let progressAt = Date.now();
        let lastAt = entity.position.clone?.() ?? entity.position; // soak 12 (E): where its drop falls
        while (world.getNearbyEntities(bot, 24).includes(entity)) {
            lastAt = entity.position.clone?.() ?? entity.position;
            // #652 review 5: the named target restamped each round (a chase longer than ATTACK_GUARD.targetMs stays named);
            // review 6: the inventory just before the kill (a fight's other pickups are not its drop).
            bot.rotnAttackTarget = { id: entity.id, by: 'attack (pvp)', at: Date.now() };
            sinceStart = killCounts(bot);
            await new Promise(resolve => setTimeout(resolve, ATTACK_PROGRESS.tickMs));
            if (bot.interrupt_code) {
                bot.pvp.stop();
                return false;
            }
            // Soak 16 (F5): !attack on an animal re-checks the herd rule during the chase (a herd that gathered).
            let risk = null;
            try { risk = stillAllowed?.(bot, entity) ?? null; } catch { risk = null; }
            if (risk) {
                bot.pvp.stop();
                markUnreachable(bot, entity);
                log(bot, `Stopped attacking the ${entity.name}: ${risk}. Find a lone one, away from others of its breed.`);
                return false;
            }
            const d = bot.entity.position.distanceTo(entity.position);
            const h = healthOf(entity);
            if (d <= best - 1 || (h !== null && health !== null && h < health) || (h === null && d <= 3)) progressAt = Date.now();
            best = Math.min(best, d);
            if (h !== null) health = h;
            if (Date.now() - progressAt >= ATTACK_PROGRESS.stallMs) {
                bot.pvp.stop();
                markUnreachable(bot, entity);
                const p = entity.position;
                return fail(bot, 'unreachable', `Could not reach the ${entity.name} at ${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}: no closer and no hit for ${ATTACK_PROGRESS.stallMs / 1000} s; leaving it alone for ${ATTACK_PROGRESS.skipMs / 60_000} min. Try another one, or !forage.`, p, 'attack');
            }
        }
        log(bot, `Successfully killed ${entity.name}.`);
        // Soak 12 (E, 14:51:18): !attack killed the ewe and said "Picked up 0 items." at once, before the
        // drop fell (it comes after the death animation). The hunt's kill pickup (soak 11 H1): wait for
        // the drop where it died, pick it up, and say what.
        const drops = !bot.interrupt_code ? await pickupKillDrops(bot, lastAt, { since: sinceStart }) : null;
        log(bot, `Its drop: ${killDropsText(drops)}.`);
        return true;
    }
}

export async function defendSelf(bot, range=9, isEnemy=(entity) => mc.isHostile(entity), keepFighting=() => true) {
    /**
     * Defend yourself from all nearby hostile mobs until there are no more.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} range, the range to look for mobs. Defaults to 8.
     * @param {function} isEnemy, which mobs to fight (skills-rotn D2c: the modes pass rotn-data's
     *   "fight" mobs, so an enderman or a creeper is never attacked). Defaults to mc.isHostile.
     * @param {function} keepFighting, checked each round: false ends the fight (D2c, #186 review:
     *   a creeper or more mobs arriving mid-fight must lead to a retreat). Defaults to always.
     * @returns {Promise<boolean>} true if the bot found any enemies and has killed them, false if no entities were found.
     * @example
     * await skills.defendSelf(bot);
     * **/
    bot.modes.pause('self_defense');
    bot.modes.pause('cowardice');
    // #508 review 5: the same mobs threatPlan fights: never a given-up or submerged one (an eel picked
    // over the zombie), unless it is hurting the bot.
    const chosen = isEnemy;
    isEnemy = (e) => chosen(e) && fightable(bot, e);
    let attacked = false;
    const fight = {}; // one line when the weapon cannot be taken in hand (G3 round 7 B)
    const journal = fightJournal(bot, 'open'); // G4 #5: "[survival] fight start/end"
    // #384 nit 2: every start gets its end (a throw ends it as 'interrupted').
    let outcome = 'interrupted';
    let enemy = world.getNearestEntityWhere(bot, isEnemy, range);
    let fought = null; // the mob last attacked (soak 6: fights interrupted again and again on it)
    // (g): the stall guard (DEFEND_PROGRESS): a hurt, a health drop or a block closer is progress.
    let progress = { id: null, at: Date.now(), best: Infinity, health: null };
    // Soak 12 (D1, D2): the hits the bot sends (mineflayer-pvp calls bot.attack), for the stall guard and the swing lines.
    const swing = { at: -Infinity, prev: null, before: null, target: null, pending: false, lineAt: -Infinity };
    const origAttack = typeof bot.attack === 'function' ? bot.attack : null;
    if (origAttack) {
        bot.attack = function (target, ...rest) {
            const stamp = () => {
                const now = Date.now();
                swing.prev = Number.isFinite(swing.at) ? now - swing.at : null;
                // #594 re-review 2: the mob's health at the real send (after a Better Combat wait, not at the call).
                Object.assign(swing, { at: now, before: healthOf(target), target, pending: true });
            };
            // #594 review 1: only a hit that went out counts. Better Combat's path resolves {sent: false,
            // reason: 'sight'|'reach'} for a mob in reach but out of sight, which mineflayer-pvp keeps calling
            // every cooldown: stamped on the call, every sun-fire hurt was progress and the guard never fired.
            // A promise: stamped when it resolves sent (at the real send, after a cooldown wait); vanilla's
            // undefined return: at once.
            const r = origAttack.call(this, target, ...rest);
            if (r && typeof r.then === 'function') return r.then((x) => { if (attackSent(x)) stamp(); return x; });
            stamp();
            return r;
        };
    }
    const hitRecently = (slack = 0) => Date.now() - swing.at <= DEFEND_PROGRESS.hitMs + slack;
    const onHurt = (e) => { if (e?.id != null && e.id === progress.id && hitRecently()) progress.at = Date.now(); };
    bot.on?.('entityHurt', onHurt);
    try {
        while (enemy) {
            if (progress.id !== enemy.id) progress = { id: enemy.id, at: Date.now(), best: Infinity, health: healthOf(enemy) };
            await equipHighestAttack(bot, fight);
            if (bot.entity.position.distanceTo(enemy.position) >= 4 && enemy.name !== 'creeper' && enemy.name !== 'phantom') {
                try {
                    bot.pathfinder.setMovements(guardedMovements(bot)); // soak 17 T: the walk rules (movements.js)
                    await boundedGoto(bot, new pf.goals.GoalFollow(enemy, 3.5), GO_TO_LIMITS.stepMs);
                } catch (err) {/* might error if entity dies, ignore */}
            }
            if (bot.entity.position.distanceTo(enemy.position) <= 2) {
                try {
                    bot.pathfinder.setMovements(guardedMovements(bot)); // soak 17 T
                    let inverted_goal = new pf.goals.GoalInvert(new pf.goals.GoalFollow(enemy, 2));
                    await boundedGoto(bot, inverted_goal, GO_TO_LIMITS.stepMs);
                } catch (err) {/* might error if entity dies, ignore */}
            }
            journal.start(enemy); // #384 nit 1: at the first attack, not before the equip and the walk
            journal.weapon(); // soak 7 (c): what it holds
            fought = enemy;
            bot.rotnAttackTarget = { id: enemy.id, by: 'defendSelf', at: Date.now() }; // soak 16 death 2: the guard
            bot.pvp.attack(enemy);
            attacked = true;
            await new Promise(resolve => setTimeout(resolve, 500));
            // Soak 12 (D2): the last hit sent, journaled at most every swingLineMs (its mob's health before it and now).
            if (swing.pending && Date.now() - swing.lineAt >= DEFEND_PROGRESS.swingLineMs) {
                swing.pending = false;
                swing.lineAt = Date.now();
                const t = swing.target;
                console.log(swingLine(t ? mobName(t) : 'unknown', bot.heldItem?.name, swing.prev, swing.before, !t || !bot.entities?.[t.id] ? 'gone' : healthOf(t)));
            }
            if (bot.entities?.[fought.id] && progress.id === fought.id) {
                const d = bot.entity.position.distanceTo(fought.position), h = healthOf(fought);
                // Soak 12 (D1): a health drop counts only with a hit sent just before it (not the sun's fire).
                if (d <= progress.best - 1 || (h !== null && progress.health !== null && h < progress.health && hitRecently(500))) progress.at = Date.now();
                progress.best = Math.min(progress.best, d);
                if (h !== null) progress.health = h;
                if (Date.now() - progress.at >= DEFEND_PROGRESS.stallMs && !bot.interrupt_code) {
                    bot.pvp.stop();
                    markUnreachable(bot, fought);
                    log(bot, `Stopped fighting the ${fought.name}: no hit landed and no closer for ${DEFEND_PROGRESS.stallMs / 1000} s (out of reach or out of sight); leaving it alone for ${UNREACHABLE.skipMs / 60_000} min.`);
                    outcome = 'stopped';
                    break;
                }
            }
            enemy = world.getNearestEntityWhere(bot, isEnemy, range);
            if (bot.interrupt_code) {
                bot.pvp.stop();
                outcome = 'interrupted';
                return false;
            }
            if (enemy && !keepFighting()) {
                log(bot, `Stopped fighting: the situation changed.`);
                outcome = 'stopped';
                break;
            }
        }
        if (!enemy) outcome = 'gone'; // no enemy left in range (killed when the first one is dead or gone from the world)
    } finally {
        bot.removeListener?.('entityHurt', onHurt);
        if (origAttack) bot.attack = origAttack;
        journal.end(outcome);
        // Soak 6 (the eel loop): the third fight in a row on one mob that ends interrupted gives it up.
        const n = noteFightEnd(bot, fought, outcome);
        if (n) console.log(`[survival] giving up on ${fought.name}: ${n} fights in a row on it were interrupted; leaving it alone for ${UNREACHABLE.skipMs / 60_000} min`);
        // Soak 11 (A3), #584 review 4: the weapon back in the off hand however the fight ends (an
        // interrupt returns from the loop), after pvp stops; not after an equip the server rejected
        // (G3 round 7 B: no more equip tries this fight).
        bot.pvp.stop();
        if (!fight.equipFailed) { try { await rearmWeapon(bot); } catch { /* best effort */ } }
    }
    if (attacked)
        log(bot, `Successfully defended self.`);
    else
        log(bot, `No enemies nearby to defend self from.`);
    return attacked;
}


/**
 * In the night shelter (G3 round 9 B): how far the bot hits from where it stands, and how often.
 * #331 review 3: a fight is capped (maxMs, maxSwings, and sameTargetSwings hits on one mob whose
 * health did not go down), so the night routine gets to repair the opening; after a fight,
 * self_defense waits restMs before it fights again, so the repair starts first.
 * Soak 7 (death 1): never capped while the mob is in reach and hurting the bot (the cap ended the
 * bot's hits, not the zombie's). swingMs null: each swing waits for the held weapon's cooldown
 * (threats.attackCooldownMs: Better Combat's, else the vanilla class's; 600 ms before, under an axe's
 * 1250); a number overrides it (tests). Better Combat plan step 2 (#521): bot.attack is awaited and
 * only a swing that went out counts; after unsentMax swings in a row that did not, the fight stops.
 * (g), net-forge #541: a hit Better Combat refuses for 'reach' or 'sight' (the mob in the bot's melee
 * reach but past Better Combat's, or behind a block's corner) is not an unsent swing: the fight looks
 * again every blockedWaitMs, and after blockedMs of nothing but those it ends ("in reach but out of
 * sight"), so the night routine's re-seal and burrow can act; the bot cannot step out of its cell.
 */
export const SHELTER_FIGHT = { reach: 3, swingMs: null, maxMs: 6000, maxSwings: 8, sameTargetSwings: 4, restMs: 1500, unsentMax: 3, blockedWaitMs: 250, blockedMs: 3000,
    backoffMs: 30_000, backoffMaxMs: 120_000, backoffMoved: 1, recentMs: 120_000, staleMs: 600_000, recordsMax: 16 };


/** Whether an entity is within SHELTER_FIGHT.reach of the bot's feet. */
export function inShelterReach(bot, entity) {
    return !!entity?.position && bot.entity.position.distanceTo(entity.position) <= SHELTER_FIGHT.reach;
}

/**
 * Soak 19 (A, 15:48:41-15:53:34, the lead's answer 2): a fight from the shelter that ended on refused hits only
 * ('sight' or 'reach', BLOCKED_REASONS: the fight cannot hit either way) with no swing at that mob. The zombie stood
 * behind the corner, 1.4 blocks away; after each 3 s fight and the 1.5 s rest the same zombie was taken again, about
 * 62 times, and the night routine's fight-first held the repair off all along. That mob is not fought from the shelter
 * for SHELTER_FIGHT.backoffMs, doubling with each back-off on it up to backoffMaxMs. Other mobs are still fought.
 * One "[shelter]" line per back-off.
 * #693 review 1: one record per mob (bot.rotnShelterBlocks, a Map by entity id, pruned: a mob gone or a record past
 * staleMs after its end is dropped, and at most SHELTER_FIGHT.recordsMax are kept): two refused zombies on two
 * diagonals no longer take turns.
 * #693 review 3 (the lead's decision): a diagonal zombie can hit with no sight (1.12 melee reach about 1.43, the
 * diagonal 1.41). A hurt ends a back-off once, so one fight is tried: when that fight starts (triedAt) the back-off holds
 * again until its time, whether the fight is refused or cut short (the night routine's repair interrupts it), and the
 * next back-off runs its whole time (hurts do not end it). Hits every second would otherwise give a fight every 5 s, or
 * one cut short at every breach. A back-off ended by a hurt keeps its try count (it doubles on to the cap); one ended by
 * the mob moving backoffMoved blocks or more, or forgotten (staleMs), starts again at try 1; a swing that went out at the
 * mob removes its record.
 */
const blocks = (bot) => {
    if (!(bot.rotnShelterBlocks instanceof Map)) bot.rotnShelterBlocks = new Map();
    return bot.rotnShelterBlocks;
};
const hurtSince = (bot, at) => Number.isFinite(bot?.lastDamageTime) && bot.lastDamageTime > at;
const movedFrom = (enemy, pos) => !pos || !enemy?.position
    || Math.hypot(enemy.position.x - pos.x, enemy.position.y - pos.y, enemy.position.z - pos.z) >= SHELTER_FIGHT.backoffMoved;

/** Drops the records of mobs gone, and those past staleMs after their back-off's end (noteShelterBlocked keeps at most recordsMax). */
function pruneShelterBlocks(bot, now) {
    const map = blocks(bot);
    for (const [id, b] of map) {
        if ((bot.entities && !bot.entities[id]) || now - (b.at + b.ms) > SHELTER_FIGHT.staleMs) map.delete(id);
    }
    return map;
}

export function noteShelterBlocked(bot, enemy, reason, now = Date.now()) {
    if (!bot || !enemy) return null;
    const map = pruneShelterBlocks(bot, now);
    const prev = map.get(enemy.id) ?? null;
    // #693 round 2 review 6: the try count goes on with every back-off on the same mob that has not moved, however the last
    // one ended (its time, a hurt, or a fight cut short); only moving, being forgotten (staleMs) or a swing that went out
    // (the record removed) start it again at 1.
    const keep = !!prev && !movedFrom(enemy, prev.pos);
    // The lead's decision (#693 review 3): ended early by a hurt (not hurt-proof itself): the next one is hurt-proof.
    const endedByHurt = keep && !prev.hurtProof && prev.triedAt != null;
    const n = keep ? prev.n + 1 : 1;
    const ms = Math.min(SHELTER_FIGHT.backoffMs * 2 ** (n - 1), SHELTER_FIGHT.backoffMaxMs);
    const p = enemy.position;
    const b = { id: enemy.id, name: enemy.name ?? 'mob', reason, at: now, pos: p ? { x: p.x, y: p.y, z: p.z } : null, n, ms, hurtProof: endedByHurt, triedAt: null };
    map.delete(enemy.id); // re-inserted: the Map's order is the records' age
    map.set(enemy.id, b);
    while (map.size > SHELTER_FIGHT.recordsMax) map.delete(map.keys().next().value); // the oldest first
    console.log(`[shelter] ${b.name}#${enemy.id} in reach but ${BLOCKED_REASONS[reason] ?? reason} from inside: not fighting it for ${secsText(ms)} (try ${n}${b.hurtProof ? '; a hurt does not end this one' : ''})`);
    return b;
}

/** The back-off on `enemy` while it holds, else null. */
export function shelterBlocked(bot, enemy, now = Date.now()) {
    const b = enemy && bot?.rotnShelterBlocks instanceof Map ? bot.rotnShelterBlocks.get(enemy.id) : null;
    if (!b) return null;
    if (now - b.at >= b.ms || movedFrom(enemy, b.pos)) return null;
    if (!b.hurtProof && b.triedAt == null && hurtSince(bot, b.at)) return null; // a hurt: one fight may start
    return b;
}

/** The one fight a hurt let through starts at `enemy` (#693 review 3): its back-off holds again until its time. */
export function markHurtFight(bot, enemy, now = Date.now()) {
    const b = bot?.rotnShelterBlocks instanceof Map ? bot.rotnShelterBlocks.get(enemy?.id) : null;
    if (!(b && !b.hurtProof && b.triedAt == null && now - b.at < b.ms && !movedFrom(enemy, b.pos) && hurtSince(bot, b.at))) return false;
    b.triedAt = now;
    return true;
}

/**
 * #693 review 3 (the lead's decision): a mob the shelter fight backed off from within SHELTER_FIGHT.recentMs (2 min) and
 * that has not moved, whether or not a hurt ended that back-off: the night routine does not fight it first (the repair
 * goes first: a closed shelter stops its hits), and its hit does not stop the repair.
 */
export function recentlyBlocked(bot, enemy, now = Date.now()) {
    const b = enemy && bot?.rotnShelterBlocks instanceof Map ? bot.rotnShelterBlocks.get(enemy.id) : null;
    return b && now - b.at < SHELTER_FIGHT.recentMs && !movedFrom(enemy, b.pos) ? b : null;
}

/** A swing went out at `enemy`: its record goes. */
function clearShelterBlocked(bot, enemy) {
    if (bot?.rotnShelterBlocks instanceof Map) bot.rotnShelterBlocks.delete(enemy?.id);
}

/** A mob's health when the bot knows it (mineflayer's entity.health, or 1.12 living metadata 7). */
const healthOf = (e) => (Number.isFinite(e?.health) ? e.health : Number.isFinite(e?.metadata?.[7]) ? e.metadata[7] : null);

/**
 * Fight from where the bot stands (G3 round 9 B, its night shelter with a wall open): hit the
 * nearest enemy within SHELTER_FIGHT.reach while one is in reach and keepFighting(enemy) holds (PR 5:
 * the mob in reach, for its maxDamage), at
 * most SHELTER_FIGHT.maxMs and maxSwings, and at most sameTargetSwings hits on one mob whose
 * health does not go down (when it is known); none of these caps while the mob is in its reach and
 * hurting the bot (soak 7: threats.hurtingInReach). Each swing waits for the weapon's cooldown and
 * is journaled ("[survival] swing ..."). No walk and no mineflayer-pvp (pvp.attack follows
 * its target, which took the bot out of the shelter). While it runs, bot.rotnFightingInPlace is
 * true (#334 nit: nothing else takes a block in hand then); at the end bot.rotnFightEndedAt is set.
 * @returns {Promise<boolean>} true when it hit something.
 */
export async function defendInPlace(bot, isEnemy=(entity) => mc.isHostile(entity), keepFighting=() => true) {
    bot.modes.pause('self_defense');
    bot.modes.pause('cowardice');
    const fight = {};
    const start = Date.now();
    let swings = 0, why = 'nothing left in reach';
    const same = { id: null, health: null, hits: 0 };
    // Soak 19 (A): a mob under the out-of-sight back-off is not taken (shelterBlocked). #693 round 2 review 5: the one a hurt
    // let through stays this fight's target (its back-off holds again from the fight's start, markHurtFight), so the fight
    // runs its blockedMs and ends with its own reason, not "nothing left in reach".
    const hurtFights = new Set();
    // #693 round 3 nit 3: one now per look, for the back-off check here and markHurtFight below.
    let lookNow = Date.now();
    const nearest = () => { lookNow = Date.now(); return world.getNearestEntityWhere(bot, (e) => isEnemy(e) && inShelterReach(bot, e) && (hurtFights.has(e.id) || !shelterBlocked(bot, e, lookNow)), SHELTER_FIGHT.reach + 1); };
    const journal = fightJournal(bot, 'shelter'); // G4 #5: "[survival] fight start/end"
    let outcome = 'gone';
    let last = null; // the swing before: {mob, item, sinceMs, before}, journaled at the next look
    const sayLast = () => {
        if (!last) return;
        const now = bot.entities?.[last.mob.id];
        console.log(swingLine(last.mob.name, last.item, last.sinceMs, last.before, now ? healthOf(now) : 'gone'));
        last = null;
    };
    let lastSwingAt = null, unsent = 0, blockedSince = null, blockedFor = null;
    const swungAt = new Set(); // soak 19 (A): the mobs a swing went out at in this fight
    bot.rotnFightingInPlace = true;
    try {
        for (let enemy = nearest(); enemy; enemy = nearest()) {
            const pressed = hurtingInReach(bot, enemy);
            if (!pressed && Date.now() - start >= SHELTER_FIGHT.maxMs) { why = `time limit of ${secsText(SHELTER_FIGHT.maxMs)}`; outcome = 'capped'; break; }
            if (!pressed && swings >= SHELTER_FIGHT.maxSwings) { why = `${swings} swings`; outcome = 'capped'; break; }
            const health = healthOf(enemy);
            if (same.id !== enemy.id || health === null || health !== same.health) Object.assign(same, { id: enemy.id, health, hits: 0 });
            else if (!pressed && same.hits >= SHELTER_FIGHT.sameTargetSwings) { why = `${same.hits} hits did not hurt the ${enemy.name}`; outcome = 'capped'; break; }
            journal.start(enemy);
            if (markHurtFight(bot, enemy, lookNow)) hurtFights.add(enemy.id); // #693 review 3: a fight a hurt let through is that back-off's one
            await equipHighestAttack(bot, fight); // just before the swing (#334 nit)
            journal.weapon(); // soak 7 (c): what it holds
            const item = bot.heldItem ?? null;
            const cooldown = SHELTER_FIGHT.swingMs ?? attackCooldownMs(bot, item);
            if (lastSwingAt !== null && Date.now() - lastSwingAt < cooldown) {
                await new Promise(resolve => setTimeout(resolve, cooldown - (Date.now() - lastSwingAt)));
                if (bot.interrupt_code) { why = 'interrupted'; outcome = 'interrupted'; break; }
                if (!bot.entities?.[enemy.id] || !inShelterReach(bot, enemy)) continue; // gone or out of reach while waiting: look again
            }
            sayLast();
            await bot.lookAt(enemy.position.offset(0, (enemy.height ?? 1.8) * 0.8, 0), true);
            const before = healthOf(enemy);
            // #521: Better Combat's path may wait for its cooldown, and a newer call (or the end of the
            // connection) leaves this one unsent: only a swing that went out counts and is journaled.
            // #532 re-review nit 3: a hit still waiting for Better Combat's cooldown when the bot is
            // interrupted or maxMs passes (the mob not hurting it) is cancelled (#536): it never goes out.
            // (g) nit 5: whether the mob is hurting the bot is looked at live, so one that starts hurting
            // during a long wait (a stone axe: 2.5 s) is not capped.
            const pastCap = () => !hurtingInReach(bot, enemy) && Date.now() - start >= SHELTER_FIGHT.maxMs;
            const r = await attackWatched(bot, enemy, () => (bot.interrupt_code ? 'interrupted' : pastCap() ? 'maxMs' : null));
            // The backstop: a swing that resolves after an interrupt or past maxMs (no cancelAttack, or
            // it went out between two looks) is not counted or journaled, and the fight ends.
            if (bot.interrupt_code) { why = 'interrupted'; outcome = 'interrupted'; break; }
            if (pastCap()) { why = `time limit of ${secsText(SHELTER_FIGHT.maxMs)}`; outcome = 'capped'; break; }
            if (!attackSent(r) && BLOCKED_REASONS[r?.reason]) {
                // (g): in the bot's reach but not Better Combat's, or out of sight: wait and look again.
                // #693 review 8: timed per target (a new nearest mob starts its own blockedMs).
                if (blockedFor !== enemy.id) { blockedFor = enemy.id; blockedSince = null; }
                blockedSince ??= Date.now();
                if (Date.now() - blockedSince >= SHELTER_FIGHT.blockedMs) {
                    why = `the ${enemy.name} is in reach but ${BLOCKED_REASONS[r.reason]} for ${secsText(SHELTER_FIGHT.blockedMs)}`;
                    outcome = 'stopped';
                    // Soak 19 (A): no swing at this mob in this fight: the back-off (a swing that went out ends it).
                    if (!swungAt.has(enemy.id)) noteShelterBlocked(bot, enemy, r.reason);
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, SHELTER_FIGHT.blockedWaitMs));
                if (bot.interrupt_code) { why = 'interrupted'; outcome = 'interrupted'; break; }
                continue;
            }
            if (!attackSent(r)) {
                if (r?.reason === 'ended' || ++unsent >= SHELTER_FIGHT.unsentMax) { why = `the attack was not sent (${r?.reason ?? 'unknown'})`; outcome = 'stopped'; break; }
                continue;
            }
            unsent = 0;
            blockedSince = null;
            swungAt.add(enemy.id);
            clearShelterBlocked(bot, enemy); // soak 19 (A): a swing went out
            const swungAtMs = Date.now();
            last = { mob: enemy, item: item?.name ?? null, sinceMs: lastSwingAt === null ? null : swungAtMs - lastSwingAt, before };
            lastSwingAt = swungAtMs;
            swings++;
            same.hits++;
            if (bot.interrupt_code) { why = 'interrupted'; outcome = 'interrupted'; break; }
            if (!keepFighting(nearest() ?? enemy)) { why = 'the situation changed'; outcome = 'stopped'; break; }
        }
    } finally {
        sayLast();
        bot.rotnFightingInPlace = false;
        bot.rotnFightEndedAt = Date.now();
        journal.end(outcome);
        // Soak 11 (A3): the weapon back in the off hand however the fight in place ends (#584 review 4),
        // not after a rejected equip.
        if (!fight.equipFailed) { try { await rearmWeapon(bot); } catch { /* best effort */ } }
    }
    log(bot, swings > 0 ? `Fought from inside the shelter: ${swings} swing${swings === 1 ? '' : 's'}, stopped: ${why}.`
        : outcome === 'gone' ? 'Nothing in reach to fight.' : `No swing went out from inside the shelter, stopped: ${why}.`); // #532 review: say why
    return swings > 0;
}

/**
 * Soak 17 T (the lead's decisions): every collect has a floor, its start's y - WALK_GUARD.floorBelow, fixed for the
 * whole collect (movements.setCollectFloor): no walk in it breaks a block, steps into a cell or lands a drop below it
 * (mineflayer-collectblock's own walk included), and no target below it is taken (said once). Soak 17's
 * !collectBlocks("cobblestone") dug a shaft 44 blocks down to a buried vanilla cobblestone; at 18:40 a
 * !collectBlocks("undergroundbiomes:metamorphic_stone") dug 14 down, stone after stone. A collect inside another one
 * (the cobble route's rocks, a craft's table pickup) keeps the outer floor.
 */
export async function collectBlock(bot, blockType, num=1, exclude=null, range=64, limits=COLLECT_LIMITS) {
    // Off a tree first (G3 round 4 B, as collectBlockRun): the floor is the ground's, not the treetop's (its descent and
    // the ground's targets would be below a treetop floor).
    if (num >= 1 && collectFloorY(bot) === null && standsOnTree(bot) && !(await descendFromTree(bot, currentRun(bot)))) {
        log(bot, `Not collecting ${blockType}: you are up on a tree and found no safe way down; try !moveAway or wait.`);
        return false;
    }
    const y = bot?.entity?.position?.y;
    const floor = collectFloorY(bot) === null && Number.isFinite(y) ? setCollectFloor(bot, Math.floor(y) - WALK_GUARD.floorBelow, { startY: Math.floor(y) }) : null;
    try {
        if (num >= 1) {
            const route = await cobbleRoute(bot, blockType, num, exclude, range, limits);
            if (route) {
                if (route.rest <= 0 || currentRun(bot).aborted || bot.interrupt_code) return route.made > 0;
                // Vanilla cobblestone blocks (a dungeon, a ruin) for the rest: exposed and within the floor only.
                log(bot, `Looking for ${route.rest} more as cobblestone blocks (only exposed ones, and none below y ${collectFloorY(bot)}).`);
                const more = await collectBlockRun(bot, blockType, route.rest, exclude, range, limits);
                return route.made > 0 || more;
            }
        }
        return await collectBlockRun(bot, blockType, num, exclude, range, limits);
    } finally {
        clearCollectFloor(bot, floor);
    }
}

/**
 * Soak 17 T(2) (the lead): a collect whose blocks give rocks, not the item, with the pickaxe carried:
 * - "cobblestone" with a pickaxe below Sturdy (rotn-data's only cobblestone rule, stone:0, needs level 1; the collect
 *   used to search for vanilla cobblestone blocks only, and walked to a buried one);
 * - a stone block that the rock rule (mine-stone-for-rocks) covers for the pickaxe carried: it drops 4 rocks, never
 *   itself (18:40: "undergroundbiomes:metamorphic_stone", 14 down; 18:42 the model said "4 rocks craft into a stone block").
 * Then: cobble from the rocks carried first; else collect rocks (the rock collect's rules: loose ones first, exposed
 * stone that keeps a way out, the floor) and craft them (4 of one kind make 1 cobble of that kind). Returns null when
 * this does not apply, else {made, rest}: rest is what a "cobblestone" collect may still take as exposed vanilla
 * cobblestone blocks (0 for a stone block asked for: it never drops itself).
 */
async function cobbleRoute(bot, blockType, num, exclude, range, limits) {
    const generic = isGenericCobble(blockType);
    let why = null;
    if (generic) {
        if (worldSources(blockType).some(s => toolAllows(bot, s.tool))) return null; // a Sturdy pickaxe: stone drops cobble
        why = carriedItems(bot).some(i => /pickaxe/.test(i?.name ?? ''))
            ? 'Stone here drops rocks with a pickaxe below Sturdy (cobblestone needs a level 1 pickaxe, such as iron)'
            : 'Cobblestone comes from rocks here (stone needs a pickaxe, and drops cobblestone only to a level 1 one, such as iron)';
    } else {
        const rule = worldSources('pyrotech:rock').find(r => r.id === 'mine-stone-for-rocks');
        const asked = parseName(blockType);
        const covered = !!rule && !!asked && rule.blocks.some(b => { const q = parseName(b); return q?.name === asked.name && (asked.meta == null || q.meta == null || q.meta === asked.meta); });
        const pick = covered && toolAllows(bot, rule.tool) ? allowedTool(bot, rule.tool) : null;
        if (!pick) return null;
        why = `${blockType} drops 4 rocks with your ${pick.name}, never itself`;
    }
    const run = currentRun(bot);
    const kinds = () => [...new Set(cobbleRecipes().map(r => r.gives))];
    const held = () => kinds().reduce((n, g) => n + countItem(bot, g), 0);
    const craftable = () => cobbleChoices(bot).reduce((n, c) => n + Math.floor(c.have / ROCKS_PER_COBBLE), 0);
    const before = held();
    const fromHeld = Math.min(num, craftable());
    if (fromHeld > 0) {
        log(bot, `${why}: crafting ${fromHeld} cobble from the rocks you carry first.`);
        await craftCobbleFromRocks(bot, fromHeld);
    }
    let made = Math.max(0, held() - before);
    // #665 review 8: the rocks carried were enough but the craft stopped short: no more rocks dug for a craft that fails.
    if (fromHeld > 0 && made < fromHeld) {
        log(bot, `Crafted ${made} of ${fromHeld} cobble from the rocks you carry: the craft stopped (see above), so no more rocks are collected for it.`);
        bot.rotnCollectEnd = { at: Date.now(), short: true, lastWalkFailed: false, reason: 'craft' };
        return { made, rest: 0 };
    }
    if (made < num && !run.aborted && !bot.interrupt_code) {
        const rest = num - made;
        const rocks = rest * ROCKS_PER_COBBLE;
        log(bot, `${made > 0 ? `${rest} cobble short` : why}: collecting ${rocks} rocks (pyrotech:rock) to craft ${rest} cobble (${ROCKS_PER_COBBLE} rocks of one kind make 1 cobble of that kind${generic ? '' : `, not ${blockType}`}).`);
        await collectBlockRun(bot, 'pyrotech:rock', rocks, exclude, range, limits);
        const n = Math.min(rest, craftable());
        if (n > 0 && !run.aborted && !bot.interrupt_code) await craftCobbleFromRocks(bot, n);
        made = Math.max(0, held() - before);
    }
    log(bot, `Crafted ${made} cobble from your rocks${generic ? '' : ` (instead of ${blockType})`}, of ${num} asked.`);
    const end = bot.rotnCollectEnd;
    bot.rotnCollectEnd = { at: Date.now(), short: made < num, lastWalkFailed: !!end?.lastWalkFailed, reason: end?.reason ?? null };
    bot.rotnCollects = [...(bot.rotnCollects ?? []), { item: blockType, got: made, wanted: num, reason: 'rocks', range, from: null, to: bot.entity?.position?.floored?.() ?? null, at: bot.rotnCollectEnd.at }].slice(-8);
    return { made, rest: generic ? num - made : 0 };
}

async function collectBlockRun(bot, blockType, num=1, exclude=null, range=64, limits=COLLECT_LIMITS) {
    /**
     * Collect one of the given block type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to collect.
     * @param {number} num, the number of blocks to collect. Defaults to 1.
     * @param {list} exclude, a list of positions to exclude from the search. Defaults to null.
     * @param {number} range, how far each search looks (#432 nit: !collectBlocks passes less while hungry). Defaults to 64.
     * @returns {Promise<boolean>} true if the block was collected, false if the block type was not found.
     * @example
     * await skills.collectBlock(bot, "oak_log");
     **/
    if (num < 1) {
        log(bot, `Invalid number of blocks to collect: ${num}.`);
        return false;
    }
    // blockType is a canonical name ("log", "log:0", "dirt:0"); aliases key on its bare name (#131 review).
    const baseType = parseName(blockType)?.name ?? blockType;
    // The variants the name stands for: rotn-data narrows a bare rock name to the rock
    // variants, so dirt clumps and sand piles are not "rocks" (#141 review).
    const targets = itemVariants(blockType);
    let blocktypes = [...targets];
    if (baseType === 'coal' || baseType === 'diamond' || baseType === 'emerald' || baseType === 'iron' || baseType === 'gold' || baseType === 'lapis_lazuli' || baseType === 'redstone')
        blocktypes.push(baseType+'_ore');
    if (baseType === 'dirt')
        blocktypes.push(names112.GRASS_BLOCK); // 1.12: the grass block drops dirt
    // RotN world rules (rotn-data howToGet, B2): the blocks whose breaking gives this item, if
    // the bot holds the tool the rule needs. Rocks also come from stone mined with a pickaxe
    // below Sturdy. That is also why the old cobblestone -> stone alias is gone: such stone
    // drops rocks, not cobblestone.
    const ruleTools = []; // [matcher, tool] for rules that need a tool
    const preferredTools = []; // [matcher, tool] for rules where a tool helps but is not needed (#252)
    const needsTool = [];
    const fellMatchers = []; // rotn-data "fell-tree": breaking a branch fells the whole tree
    const avoidTools = []; // [matcher, tool]: rules whose drop a tool changes (rotn-data #288 unlessTool)
    const handMatchers = []; // by-hand rules that fell no tree (a dead bush for sticks): tried before felling
    const mayGiveNone = []; // rules whose yield can be 0 (rotn-data countRange.min 0: a dead bush gives 0-2 sticks)
    const sources = worldSources(blockType);
    for (const source of sources) {
        if (!toolAllows(bot, source.tool)) {
            needsTool.push(source);
            continue;
        }
        for (const name of source.blocks)
            if (!blocktypes.includes(name)) blocktypes.push(name);
        if (source.tool) ruleTools.push([blockMatcher(source.blocks), source.tool, source.blocks]);
        else if (source.preferredTool) preferredTools.push([blockMatcher(source.blocks), source.preferredTool]);
        if (source.unlessTool) avoidTools.push([blockMatcher(source.blocks), source.unlessTool]);
        if (source.id === 'fell-tree') fellMatchers.push(blockMatcher(source.blocks));
        else if (!source.tool) handMatchers.push(blockMatcher(source.blocks));
        if (source.countRange?.min === 0) mayGiveNone.push({ matches: blockMatcher(source.blocks), mean: source.countRange.mean });
    }
    // The item's own blocks give it only with a tool the bot lacks (rotn-data #288: dirt drops
    // itself only to a shovel of level 1+; by hand it drops 4 dirt piles, and "Broke dirt but got no
    // dirt" was all the bot learned). Then collect what those blocks do give by hand and craft it
    // (4 dirt piles -> 1 dirt in the inventory grid), when rotn-data has such a way.
    const ownBlocks = (s) => s.blocks.some(b => (parseName(b)?.name ?? b) === baseType);
    if (!collectRouting && needsTool.some(ownBlocks) && !sources.some(s => ownBlocks(s) && toolAllows(bot, s.tool))) {
        const route = handRoute(bot, blockType);
        if (route) return await collectByRoute(bot, blockType, num, route, needsTool.find(ownBlocks));
    }
    // Any Dynamic Trees branch fells its tree, whichever rule names it (rotn-data #13: a branch
    // broken by hand drops the tree's logs and sticks): always the safe cut, never collect().
    // Round 9 B: a thick trunk's shell too (it was dug as a plain block).
    const fellsTree = (block) => isBranch(block) || isTrunkShell(block) || fellMatchers.some(matches => matches(block));
    // G3 round 8 A: two felled spruces gave 32 logs and 0 sticks while a dead bush stood next to the
    // bot. So a by-hand rule that fells nothing comes first (nearest first, within CL.handFirstRadius):
    // a dead bush (tier 0), then leaves reachable from the ground (tier 3; Request 17: a stick half the
    // time; wanted() never offers others). Then trees and the rest, where a species that has given this
    // bot 0 of the item loses only to a tree at most CL.speciesDetour farther (rotn-data #312: the stick
    // count follows the tree's shape, not its species, so never a long walk for it); then by-hand blocks
    // farther out. Leaves are told by the block, not by the rule's id (rotn-data's leaves-sticks rule).
    // Only when the item has both kinds of source, or a species already came up empty; otherwise one
    // plain search.
    const emptySpecies = emptyFelled(bot, baseType);
    const isHand = (block) => !fellsTree(block) && handMatchers.some(matches => matches(block));
    const canGiveNone = (block) => mayGiveNone.some(r => r.matches(block));
    // Soak 18 S18b: a rule whose mean yield is low (rotn-data's grass-tinder: 0.077, about 1 in 13).
    const lowYieldRule = (block) => mayGiveNone.find(r => r.matches(block) && Number.isFinite(r.mean) && r.mean < COLLECT_LIMITS.lowYieldMean) ?? null;
    const tierOf = (block) => (isHand(block) ? (isLeafBlock(block) ? 3 : 0) : fellsTree(block) && emptySpecies.has(block.name) ? 2 : 1);
    const tiered = (handMatchers.length > 0 && fellMatchers.length > 0) || emptySpecies.size > 0;
    // Soak 16 (R): by-hand blocks and blocks mined with a tool (rocks: loose piles, and stone with a pickaxe).
    const mines = !tiered && handMatchers.length > 0 && ruleTools.length > 0;
    // Soak 17 T: the plain search's pickaxe targets get the way-out rule too (below), so the escape module always.
    const esc = await import('./escape.js');
    // Soak 17 T: the collect floor (collectBlock): targets below it are skipped, said once (belowFloorSaid).
    // #665 round 2 nit 4: a collect that withinLimit abandoned (the command's time ran out: its action is over) runs on
    // until it sees the stop; its walks then have no collect floor (the floor holds only while its action is the current
    // one), but wanted() still filters its targets with this floorY, taken at its start.
    const floorY = collectFloorY(bot);
    const belowFloor = new Set();
    let belowFloorSaid = false;
    // #670 nit 2, #671 review 1: the way-out checks of surface targets below the floor (a walkableExit search and a walk
    // back each) have their own cap: COLLECT_LIMITS.wayChecks fresh checks a search (the counter starts again with each
    // search; a search re-tests every target, so a cap a collect ran out after a few targets). Each position's verdict is
    // memoized; the memo and the column memo are cleared at each dig of the collect (bot.rotnDigHook, below). Past the
    // cap a target is left unchecked, said apart (wayCapped), never as below the floor nor as the exposure cap's "capped".
    const wayTop = esc.topMemo(bot);
    const wayVerdict = new Map();
    const wayCapped = new Set();
    let wayChecks = 0;
    const wayMax = limits?.wayChecks ?? COLLECT_LIMITS.wayChecks;
    const belowFloorWayOut = (block) => {
        const k = leafKey(block.position);
        if (wayVerdict.has(k)) return wayVerdict.get(k);
        if (++wayChecks > wayMax) { wayCapped.add(k); return null; }
        const ok = esc.keepsWayOut(bot, block, wayTop) && walksBackToFloor(bot, block.position, { free: new Set([k]) });
        wayVerdict.set(k, ok);
        wayCapped.delete(k);
        return ok;
    };
    const buried = new Set(); // soak 17 T: pickaxe targets with no air face (the plain search), said once
    const noWayOut = [];
    let noWayOutSaid = 0;
    let exposeCapped = false;
    let freeMisses = 0; // breaks that gave nothing and used no attempt (capped at freeMissCap, set with CL below)
    let freeMissStart = null; // soak 18 S18b: when the first free miss came (the free misses' time cap, CL.freeMissMs)
    let lowYieldBreaks = 0; // soak 18 S18b: breaks of a low-mean rule's blocks, for the final line's odds
    const lowYieldNames = new Set();
    let lowYieldOdds = Infinity; // #686 review 2: the matched rules' own mean (the lowest of them), not the collect-wide one
    let leafMisses = 0; // leaves out of reach after the walk (capped at CL.unreachableLeaves, then no leaves)
    let walkMisses = 0; // other targets the walk did not reach (capped at CL.unreachableTargets)
    const outOfReach = unreachableLeaves(bot); // and other targets out of reach (round 10 B)
    const woodTarget = isWoodSearch(blockType);
    const ruleToolFor = (block) => ruleTools.find(([matches]) => matches(block))?.[1] ?? null;
    // Soak 17 T: a target a pickaxe digs (stone, ore, cobblestone).
    const pickDug = (b) => { try { return digRule(b)?.type === 'pickaxe'; } catch { return false; } };
    const avoidToolFor = (block) => avoidTools.find(([matches]) => matches(block))?.[1] ?? null;
    // Never hold a tool that changes the rule's drop (a shovel of level 1+ for dirt piles); false
    // when it cannot be let go without throwing it away (#291 review: a full inventory).
    const handOff = async (avoid) => !avoid || await stopHolding(bot, avoid);
    const cannotLetGo = (block) => `Not digging ${block.name}: you hold ${bot.heldItem?.name}, which would make it drop dirt instead of ${blockType}, `
        + 'and with a full inventory and no other item in the hotbar it could only be let go by throwing it away. Free a slot first.';
    // Count what the bot really gains, not a rule's yield (#141 review): the targets in the
    // inventory before and after each break. A block with no item (water) counts 1 per success.
    const countsItems = mc.getItemId(baseType) != null;
    // The held targets by inventory key ("pyrotech_compat:rock_igneous:7"), so the bot can say
    // which items it really gained (#145 review nit).
    const heldByKey = () => {
        const byKey = {};
        for (const item of bot.inventory.items()) {
            if (!targets.some(name => itemMatches(item, name))) continue;
            const key = inventoryKey(item) ?? item.name;
            byKey[key] = (byKey[key] ?? 0) + item.count;
        }
        return byKey;
    };
    const gainedByKey = {};
    const allHeld = () => {
        const byKey = {};
        for (const item of bot.inventory.items()) {
            const key = inventoryKey(item) ?? item.name;
            byKey[key] = (byKey[key] ?? 0) + item.count;
        }
        return byKey;
    };
    const isLiquid = baseType === 'lava' || baseType === 'water';
    let isWanted = blockMatcher(blocktypes); // the shared resolver: names and variants (#131 review)
    // A rule's tool can break during the run: stop searching that rule's blocks (B2b).
    const dropRule = (tool) => {
        const gone = new Set(ruleTools.filter(([, t]) => t === tool).flatMap(([, , names]) => names));
        blocktypes = blocktypes.filter(name => !gone.has(name) || targets.includes(name));
        ruleTools.splice(0, ruleTools.length, ...ruleTools.filter(([, t]) => t !== tool));
        isWanted = blockMatcher(blocktypes);
    };

    let collected = 0;
    // Soak 16 (E, #624 re-review nit 1): whether the collect's last walk failed (no path, out of reach): with the
    // count short, the end of the collect says so (bot.rotnCollectEnd) for its post-condition; one target out of
    // reach on the way (a cave collect that skipped one ore) is not.
    let lastWalkFailed = false;
    let keptMisses = 0; // #632 review 3: blocks the server kept (no attempt used), at most CL.unreachableTargets
    const allStart = allHeld(); // #632 review 1: what came in over the whole collect, for the final line
    const collectFrom = bot.entity?.position?.floored?.() ?? null; // round 17 M: where the collect started (the memory's Collects)
    let endReason = null; // #630 review 6: 'none' (nothing left in range), 'time' (the time limit), else null
    // CX23 soak: no target within DEATH_SPOT_RADIUS of a recent death spot for deathSpotMs: a
    // player zombie rose there and never leaves (the agenda dug dirt among them, death after death).
    // #416 review 2: not for a crafting table the bot placed and picks up again (pickUpTable).
    const deathSpots = (baseType === 'crafting_table' || typeof bot.rotnDeathSpots !== 'function' ? [] : bot.rotnDeathSpots())
        .filter(s => s.pos && Date.now() - s.at < COLLECT_LIMITS.deathSpotMs && sameDimension(bot, s.dimension));
    const nearDeath = (p) => deathSpots.some(s => Math.hypot(p.x - s.pos.x, p.z - s.pos.z) <= DEATH_SPOT_RADIUS);
    let deathSkips = 0, deathSkipsSaid = false;
    const forageRefusals = new Set(); // G4 #5: wild food blocks left alone, said once at the end
    let forageSaid = false;
    // Soak 8 (#558; the lead's escape plan PR 2): ores by water and targets the drowning reflex
    // fired twice for (wet_ore.js), by reason; said once (one line), at most WET_SKIP_MAX looked at.
    // #564 review nit: the liquids that caused them are named (water, lava, or both).
    const wetSkips = new Map(), wetLiquids = new Set();
    let wetSaid = false, wetLooked = 0;
    const WET_SKIP_MAX = 32;
    const sayDeathSkips = () => {
        // Soak 17 T: the targets below the collect floor, and buried ones (the plain search's pickaxe targets), once each.
        if (belowFloor.size && !belowFloorSaid) {
            belowFloorSaid = true;
            log(bot, `Left ${belowFloor.size} ${belowFloor.size === 1 ? 'block' : 'blocks'} for ${blockType} below y ${floorY} alone (more than ${WALK_GUARD.floorBelow} under where this collect started): a collect never digs or walks below that. Look for them nearer your level.`);
        }
        // #671 review 1: targets the way-out cap left unchecked, said apart (not "below the floor").
        if (wayCapped.size && !wayCapped.said) {
            wayCapped.said = true;
            log(bot, `Left ${wayCapped.size} ${wayCapped.size === 1 ? 'block' : 'blocks'} for ${blockType} below y ${floorY} unchecked: more than ${wayMax} way-out checks in one search. Collect again from nearer them.`);
        }
        if (buried.size && !buried.said) {
            buried.said = true;
            log(bot, `Left ${buried.size} ${buried.size === 1 ? 'block' : 'blocks'} for ${blockType} buried in the rock (no open face): a collect takes cobblestone blocks only where they lie open.`);
        }
        // G4 #5: the wild food blocks left alone (breakRefusal), at most 2 reasons, once.
        if (forageRefusals.size && !forageSaid) {
            forageSaid = true;
            log(bot, `Left alone: ${[...forageRefusals].slice(0, 2).join('; ')}.`);
        }
        if (wetSkips.size && !wetSaid) {
            wetSaid = true;
            const n = [...wetSkips.values()].reduce((a, b) => a + b, 0);
            const lava = wetLiquids.has('lava'), nonLava = wetLiquids.has('water') || wetLiquids.has('liquid');
            const into = ['water', 'lava', 'liquid'].filter(k => wetLiquids.has(k)).map(k => (k === 'liquid' ? 'a liquid' : `the ${k}`)).join(' or ') || 'the water';
            const where = lava ? (nonLava ? 'on dry ground away from the lava' : 'away from the lava') : 'on dry ground';
            log(bot, `Skipped ${n} ${blockType} that would put you in ${into}: ${[...wetSkips].map(([why, k]) => `${why} (${k})`).join(', ')}. Look for some ${where}.`);
        }
        if (deathSkips === 0 || deathSkipsSaid) return;
        deathSkipsSaid = true;
        log(bot, `Some were left alone: within ${DEATH_SPOT_RADIUS} blocks of where you died recently (a player zombie rises there and never leaves).`);
    };
    // Gate2 B (late pickups): a drop can land after its break was counted (a stick from leaves,
    // still falling through the canopy) and be picked up with a later break, or after the last.
    // The collect's final count is checked against what it started with (below); a break that
    // gave none says "no X yet" (its drop may still come), and the final line says when items
    // picked up outside the breaks' counts are in it (only then is a late pickup certain). Short
    // lines (#375 nit 3): the agent reads the output cut to its first and last 250 chars.
    const startHeld = countsItems ? heldByKey() : null;
    let lateNote = '';

    // Soak 17 T: its safeToBreak (wanted(), below) keeps the collect floor too (movements.targetCheckMovements).
    const movements = targetCheckMovements(bot);
    movements.dontMineUnderFallingBlock = false;
    movements.dontCreateFlow = true;

    // Blocks to ignore safety for, usually next to lava/water
    const unsafeBlocks = ['obsidian'];

    // Bounded (G3 review of #221): bot.collectBlock.collect has no time limit. Each block gets
    // COLLECT_LIMITS.blockMs (then it is given up and skipped), the whole run totalMs. `limits`: the
    // craft's table pickup passes its own (soak 9), so the collect ends by itself too.
    const CL = limits;
    // Soak 18 S18b (#674's grass-tinder, mean 0.077): with 6 free misses !collectBlocks("pyrotech:tinder", 3) stopped
    // after about 9 grass (0.7 tinder expected). The cap is about the breaks num items take at the lowest mean among the
    // usable rules that can give none (1.5 x num / mean, less the num attempts), at least CL.freeMisses (a dead bush,
    // mean 1, stays at 6), at most CL.freeMissMax; and free misses stop counting after CL.freeMissMs.
    const lowMean = Math.min(Infinity, ...mayGiveNone.map(r => r.mean).filter(m => Number.isFinite(m) && m > 0));
    const freeMissMax = CL.freeMissMax ?? COLLECT_LIMITS.freeMissMax;
    const freeMissMs = CL.freeMissMs ?? COLLECT_LIMITS.freeMissMs;
    const freeMissCap = Number.isFinite(lowMean)
        ? Math.min(Math.max(CL.freeMisses, freeMissMax), Math.max(CL.freeMisses, Math.ceil(1.5 * num / lowMean) - num))
        : CL.freeMisses;
    const run = currentRun(bot);
    const runStart = Date.now();
    const givenUp = [];
    const tooHard = new Set(); // #595 review 2: block names Tool Progression kept from the held tool (said once each)
    const refusedTrees = new Set(); // trees fellTree found no safe place for: said once (G3 round 5 A)
    // Fall safety (G3 round 4 B, fall_safety.js): off a tree first; mineflayer-collectblock's own
    // walks never drop over 3 blocks nor break a branch; leaves only from the ground.
    if (standsOnTree(bot) && !(await descendFromTree(bot, run))) {
        log(bot, `Not collecting ${blockType}: you are up on a tree and found no safe way down; try !moveAway or wait.`);
        return false;
    }
    // Intended to last (#256 nit): mineflayer-collectblock keeps one Movements for every collect, so
    // this makes all its walks fall-safe from the first collect on (fallSafe marks it, so only once).
    if (bot.collectBlock?.movements) fallSafe(bot.collectBlock.movements);
    // Soak 17 T: and guarded (movements.js): the collect floor and the pickaxe's keep hold in the plugin's own walk, which
    // dug soak 17's shaft (it has no floor of its own: the collect's is read at each search).
    if (bot.collectBlock?.movements) guardMovements(bot, bot.collectBlock.movements, { floorY: null });
    for (let i=0; i<num && collected<num; i++) { // collected counts the items really gained (a stone can give 4 rocks)
        wayChecks = 0; // #671 review 1: the way-out cap is a search's
        // G3 round 9 B: a stop (interrupt_code) ends the collect here too, not only at the loop's end,
        // which a break that threw skipped: the next block was started until the stop's 10 s ran out
        // and the process was killed ("Code execution refused stop after 10 seconds").
        if (run.aborted || bot.interrupt_code) break;
        if (Date.now() - runStart >= CL.totalMs) {
            endReason = 'time';
            log(bot, `Stopped collecting ${blockType}: time limit of ${secsText(CL.totalMs)} reached.`);
            break;
        }
        const wanted = (block) => {
            if (!isWanted(block)) {
                return false;
            }
            // findBlocks' section scan passes blocks without a position (G3 round 2 B: "Cannot read
            // properties of null (reading 'x')" after the first give-up).
            if (block.position && givenUp.some(p => p.equals(block.position))) return false;
            // Soak 17 T (the lead): nothing below the collect floor, open cave or not; only a block at the surface when the
            // collect began (#665 round 1: a log or dirt in a valley under open sky) is taken there.
            // #665 round 2 (blocker): and, whatever its tool, its break keeps a walkable way out (escape.keepsWayOut) and a
            // walk back up to the floor (a pit's bottom under open sky passes neither).
            // #665 round 3 nit, #671 review 1: the way-out check with one column memo, memoized per position, capped a search.
            if (block.position && floorY !== null && block.position.y < floorY) {
                const surface = surfaceTargetBelowFloor(bot, block.position);
                const way = surface ? belowFloorWayOut(block) : false;
                if (way === null) return false; // past the cap: unchecked (said apart)
                if (!way) { belowFloor.add(leafKey(block.position)); return false; }
            }
            // Leaves only where the bot can reach them standing on the ground: never climb for them.
            if (isLeafBlock(block) && !leafFromGround(bot, block)) return false;
            // Round 9 B: not leaves once CL.unreachableLeaves were out of reach in this collect, nor
            // one this bot found out of reach in the last CL.unreachableMs.
            if (isLeafBlock(block) && leafMisses >= CL.unreachableLeaves) return false;
            // Round 10 B: nor any target this bot could not walk to in the last CL.unreachableMs.
            if (block.position) {
                const since = outOfReach.get(leafKey(block.position));
                if (since !== undefined && Date.now() - since < CL.unreachableMs) return false;
                if (deathSpots.length && nearDeath(block.position)) { deathSkips++; return false; }
            }
            // Wood only on the surface: never a log underground (G3 round 5 A rerun).
            if (block.position && woodTarget && world.isUnderground(bot, block.position)) return false;
            // G4 #5: a wild food block only when ripe, never a berry bush (picked, not broken), a
            // hazard plant or a crop that may be a player's (foraging.js breakRefusal).
            if (block.position && forageInfo(block)) {
                const why = breakRefusal(bot, block, { bases: forageBases(bot) });
                if (why) { forageRefusals.add(why); return false; }
            }
            if (exclude) {
                for (let position of exclude) {
                    if (block.position.x === position.x && block.position.y === position.y && block.position.z === position.z) {
                        return false;
                    }
                }
            }
            if (isLiquid) {
                // collect only source blocks
                return block.metadata === 0;
            }
            
            return movements.safeToBreak(block) || unsafeBlocks.includes(block.name);
        };
        const nearestOf = (tier, radius = range) => world.getNearestBlocksWhere(bot, block => tierOf(block) === tier && wanted(block), Math.min(radius, range), 1);
        let blocks = [];
        if (mines) {
            // Soak 16 (R, the lead): loose ones by hand first, within CL.mineHandRadius (soak 15: the nearest stone, under
            // the bot, beat the loose rocks); then a mined block that is exposed and keeps a walkable way out once
            // broken (escape.keepsWayOut), nearest first among CL.mineCandidates; then any mined block with a way out;
            // then loose ones farther out. A mined block with no way out is skipped (said once per collect).
            const loose = (radius) => world.getNearestBlocksWhere(bot, b => isHand(b) && wanted(b), Math.min(radius, range), 1);
            // #630 review 5: one column memo for the pick; the exposure check is bounded (CL.exposeChecks a pick: past it
            // the search ends with what it found). A block with no air face never has a walkable way out once
            // broken (its six sides are solid), so there is no second pass over unexposed ones.
            const mined = () => {
                const top = esc.topMemo(bot);
                let checks = 0;
                // #630 re-review 1: past the cap the search ends with what it found, and says it was cut short ('capped').
                const exposed = (b) => {
                    if (!b.position) return true;
                    if (++checks > CL.exposeChecks) { exposeCapped = true; return false; }
                    return esc.exposedBlock(bot, b);
                };
                const cands = world.getNearestBlocksWhere(bot, b => !isHand(b) && !!ruleToolFor(b) && wanted(b) && exposed(b), range, CL.mineCandidates);
                for (const b of cands) {
                    if (esc.keepsWayOut(bot, b, top)) return [b];
                    noWayOut.push(b);
                    if (b.position) givenUp.push(b.position.clone ? b.position.clone() : b.position);
                }
                return [];
            };
            blocks = loose(CL.mineHandRadius);
            if (blocks.length === 0) blocks = mined();
            if (blocks.length === 0) blocks = loose(range);
            if (noWayOut.length > noWayOutSaid) {
                const b = noWayOut[noWayOut.length - 1];
                log(bot, `Skipped ${noWayOut.length} ${noWayOut.length === 1 ? 'block' : 'blocks'} to mine (${b.name} at ${b.position.x}, ${b.position.y}, ${b.position.z}${noWayOut.length > 1 ? ' and others' : ''}): breaking ${noWayOut.length === 1 ? 'it' : 'them'} would leave no walkable way out.`);
                noWayOutSaid = noWayOut.length;
            }
        }
        else if (!tiered) {
            // Soak 17 T (the lead's addendum, 18:40; #665 round 1): a target a pickaxe digs (stone, ore, cobblestone) only when
            // its break keeps a walkable way out (soak 16 R's rule for mined stone); one below the bot's feet is checked
            // (keepsWayOut), one at or above them is reached and left by a level tunnel. Vanilla cobblestone (a dungeon's
            // walls) also only where it lies open (an air face; decision 1).
            const top = esc.topMemo(bot);
            let checks = 0;
            const feetY = Math.floor(bot.entity?.position?.y ?? 0);
            const open = (b) => {
                if (!b.position || b.name !== 'cobblestone') return true;
                if (++checks > CL.exposeChecks) { exposeCapped = true; return false; }
                if (esc.exposedBlock(bot, b)) return true;
                buried.add(leafKey(b.position));
                return false;
            };
            const cands = world.getNearestBlocksWhere(bot, b => wanted(b) && open(b), range, CL.mineCandidates);
            blocks = [];
            for (const b of cands) {
                // A wet one is taken here and skipped by the wet-ore rule below (said with its liquid), not as "no way out".
                if (!b.position || !pickDug(b) || wetOreSkip(bot, b) || b.position.y >= feetY || esc.keepsWayOut(bot, b, top)) { blocks = [b]; break; }
                noWayOut.push(b);
                givenUp.push(b.position.clone ? b.position.clone() : b.position);
            }
            if (noWayOut.length > noWayOutSaid) {
                const b = noWayOut[noWayOut.length - 1];
                log(bot, `Skipped ${noWayOut.length} ${noWayOut.length === 1 ? 'block' : 'blocks'} to mine (${b.name} at ${b.position.x}, ${b.position.y}, ${b.position.z}${noWayOut.length > 1 ? ' and others' : ''}): breaking ${noWayOut.length === 1 ? 'it' : 'them'} would leave no walkable way out.`);
                noWayOutSaid = noWayOut.length;
            }
        }
        else {
            blocks = nearestOf(0, CL.handFirstRadius);
            if (blocks.length === 0) blocks = nearestOf(3, CL.handFirstRadius);
            if (blocks.length === 0) {
                const fresh = nearestOf(1), empty = emptySpecies.size > 0 ? nearestOf(2) : [];
                const far = (b) => b.position.distanceTo(bot.entity.position);
                blocks = fresh.length && (!empty.length || far(fresh[0]) <= far(empty[0]) + CL.speciesDetour) ? fresh : empty;
            }
            if (blocks.length === 0) blocks = nearestOf(0);
            if (blocks.length === 0) blocks = nearestOf(3);
        }

        if (blocks.length === 0) {
            endReason = exposeCapped ? 'capped' : 'none';
            if (collected === 0)
                log(bot, `No ${blockType} nearby to collect.`);
            else
                log(bot, `No more ${blockType} nearby to collect.`);
            sayDeathSkips();
            // Say which other source the bot could use with the right tool (B2).
            for (const source of needsTool)
                log(bot, `${source.text} That needs ${describeTool(source.tool)}.`);
            break;
        }
        const block = blocks[0];
        // Soak 8: an ore with a liquid beside it or no dry footing within reach, or a target the
        // drowning reflex fired twice for, is given up for this collect; the next one is looked at.
        const wet = wetOreSkip(bot, block);
        if (wet) {
            givenUp.push(block.position.clone ? block.position.clone() : block.position);
            wetSkips.set(wet.why, (wetSkips.get(wet.why) ?? 0) + 1);
            for (const k of wet.liquids) wetLiquids.add(k);
            if (++wetLooked >= WET_SKIP_MAX) break;
            i--; // not an attempt
            await new Promise(resolve => setImmediate(resolve)); // #564 review 3: never one long block over many ores
            continue;
        }
        // A rule's tool decides what drops: below Sturdy stone gives rocks, a Sturdy pickaxe
        // cobblestone. So equip a tool the rule accepts, not the fastest (#141 review).
        const ruleTool = ruleToolFor(block);
        if (ruleTool) {
            const ruleItem = allowedTool(bot, ruleTool);
            if (!ruleItem) { // it broke or was dropped since the search began (lead, before G3)
                log(bot, `No longer have ${describeTool(ruleTool)} to break ${block.name}; skipping those blocks.`);
                dropRule(ruleTool);
                i--; // finding the tool gone is not an attempt (#145 review nit); dropRule removes the rule, so this ends
                continue;
            }
            await bot.equip(ruleItem, 'hand');
        }
        else if (avoidToolFor(block)) {
            // rotn-data #288: by hand (or a lesser tool), never the tool that changes the drop;
            // mineflayer-tool would pick the fastest, which is that shovel.
            if (!await handOff(avoidToolFor(block))) {
                log(bot, cannotLetGo(block));
                break;
            }
        }
        else if (canGiveNone(block) && isHand(block)) {
            // #311 review: by hand or with anything but shears (sheared, a dead bush drops itself and no
            // stick; equipForBlock could pick shears, since any tool breaks it at once). Shears have no
            // tool class in the dump, so they are told by name.
            if (!await stopHoldingWhere(bot, isShears)) {
                log(bot, `Not breaking ${block.name}: you hold shears, which would make it drop itself instead of ${blockType}, and no free slot to put them in. Free a slot first.`);
                break;
            }
        }
        else {
            // A preferred tool (an axe to fell a tree, rotn-data #252) when the bot holds one; else the hand.
            const preferred = preferredTools.find(([matches]) => matches(block))?.[1];
            const prefItem = preferred ? allowedTool(bot, preferred) : null;
            if (prefItem) await bot.equip(prefItem, 'hand');
            // Soak 17 L5 (17:29:25: "[tool] spartanweaponry:club_wood broke (used up) on pyrotech_compat:rock_metamorphic"):
            // a by-hand target (a rock pile) is broken holding nothing that wears (the weapon the re-arm keeps in the main
            // hand, or a tool), as the leaf collect does; the action's re-arm takes the weapon back after it.
            else if (isHand(block)) await stopHoldingWhere(bot, wearsOnBreak).catch(() => false);
            else await bot.tool.equipForBlock(block); // (the off-hand pickaxe: the action boundary, library/hands.js)
        }
        if (run.aborted) break;
        if (isLiquid) {
            const bucket = bot.inventory.findInventoryItem('bucket');
            if (!bucket) {
                log(bot, `Don't have bucket to harvest ${blockType}.`);
                return false;
            }
            await bot.equip(bucket, 'hand');
        }
        const itemId = bot.heldItem ? bot.heldItem.type : null
        if (!block.canHarvest(itemId)) {
            log(bot, `Don't have right tools to harvest ${blockType}.`);
            return false;
        }
        // Soak 14 (F2, net-forge (C)): a block whose dig would take longer than its limit, with the tool now in
        // hand and the bot's effects (Hunger Overhaul's Mining Fatigue at low food; a stale one after a respawn
        // made dirt by hand 926 s, and the collect waited 90 s a block for 0 piles) is not started: said (and a
        // [dig] line), given up, the next one tried.
        if (!isLiquid && !fellsTree(block) && !isLeafBlock(block)) {
            const { estMs } = digBudget(bot, block);
            const cap = Math.min(DIG_STALL.maxEstMs, CL.blockMs);
            if (Number.isFinite(estMs) && estMs > cap) {
                const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
                const fx = effectsText(bot);
                console.log(digLine(bot, block, { what: `not started: it would take ${secs(estMs)}, over ${secs(cap)}`, estMs }));
                // #614 review 4 (the lead): the next block of this type would be as slow: the collect stops here, one line.
                log(bot, `Stopped collecting ${blockType}: digging ${block.name} would take ${secs(estMs)}${fx !== 'none' ? ` (effects ${fx}: low food gives Mining Fatigue on this pack; eat first)` : ' with what you hold'}.`);
                break;
            }
        }
        // The drowning reflex counts against this target while it is being collected (wet_ore.noteDrowning).
        bot.rotnCollectTarget = block.position;
        try {
            let success = false, unreachable = false, missed = false;
            let cancelled = false; // #356 review 1: the block's time limit passed; a fell still running ends
            const before = heldByKey();
            const allBefore = allHeld();
            let lastDrop = null; // soak 19 C: this attempt's drop wait (awaitDrop), when it had one
            const digsFrom = bot.rotnDigs?.count ?? 0; // soak 16 (C2): the walk's own digs, named apart
            // #632 review 2 and 4 (the lead): "it gave" counts from the target's own dig (seen by the bot.dig wrapper,
            // library/hands.js) or its fell; the walk's window ends there (a fell's cuts and later digs are not the walk).
            let targetStart = null;
            const markTarget = () => { targetStart ??= { held: allHeld(), n: bot.rotnDigs?.count ?? 0 }; };
            bot.rotnDigHook = (b) => { noteCollectDig(bot, b?.position); wayTop.clear(); wayVerdict.clear(); if (block.position && b?.position && b.position.x === block.position.x && b.position.y === block.position.y && b.position.z === block.position.z) markTarget(); };
            // Soak 18 S18c (E): this attempt's own pickup wait end (the collectblock patch's lastPickup), for the no-yet line.
            try { if (bot.collectBlock) bot.collectBlock.lastPickup = null; } catch { /* read-only: no diagnostics */ }
            const breakIt = async () => {
                if (isLiquid) return await useToolOnBlock(bot, 'bucket', block);
                // By hand when the block has no collision box (a rock pile), or when a rule's tool must
                // stay equipped: bot.collectBlock.collect would re-equip the fastest tool (B2).
                // A Dynamic Trees branch fells the whole tree, which falls as one entity and can
                // crush the bot (G3 round 3 B): cut it safely (fellTree), and collect its logs after
                // the fall, around the tree (G3 smoke C+D).
                if (fellsTree(block)) {
                    markTarget(); // #632 review 4: the fell begins: its cuts are the target's, not the walk's
                    const r = await fellTree(bot, block, run, refusedTrees, { cancelled: () => cancelled });
                    for (const p of r.skip) givenUp.push(p);
                    return r.cut;
                }
                // Leaves from the ground (G3 round 4 B), not with collectBlock's walk into the tree.
                if (isLeafBlock(block)) {
                    // Soak 10 (W4): never with a tool that wears in hand (15:28-15:30: the stick collect broke
                    // leaves holding the crude axe, which then had no use left). A full hotbar of tools: as it is.
                    await stopHoldingWhere(bot, wearsOnBreak).catch(() => false);
                    const r = await breakLeafFromGround(bot, block, run);
                    if (!r) givenUp.push(block.position.clone ? block.position.clone() : block.position);
                    // Round 9 B: out of reach after the walk is remembered, and uses no attempt (below).
                    if (!r && !run.aborted) {
                        outOfReach.set(leafKey(block.position), Date.now());
                        unreachable = true;
                    }
                    return r;
                }
                // A rule whose drop a tool changes is dug here too: bot.collectBlock.collect would
                // equip the fastest tool (rotn-data #288).
                const avoid = avoidToolFor(block);
                // #665 review 2: a pickaxe target too (mineflayer-collectblock checks its own movements' safeToBreak and drops
                // the target silently while the pickaxe is at its keep: the target's own dig is no walk), and a surface
                // target below the floor (the floor bars that break in the plugin's walk).
                const belowFloorTarget = block.position && floorY !== null && block.position.y < floorY;
                if (ruleTool || avoid || mc.mustCollectManually(block.name) || pickDug(block) || belowFloorTarget) {
                    await goToPosition(bot, block.position.x, block.position.y, block.position.z, 2);
                    // #340 nit 2: a stopped walk returns (goToGoal gives false on PathStopped): never a
                    // dig at a block the bot did not reach.
                    if (run.aborted || bot.interrupt_code) return false;
                    // Round 10 B: a walk that ended out of reach (no path) digs nothing; the target is
                    // skipped and remembered, and uses no attempt (below).
                    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
                    if (eye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) > TREE_SAFETY.leafReach + 0.5) {
                        log(bot, `Could not reach ${block.name} at ${block.position.x}, ${block.position.y}, ${block.position.z}; skipping it.`);
                        givenUp.push(block.position.clone ? block.position.clone() : block.position);
                        outOfReach.set(leafKey(block.position), Date.now());
                        missed = true;
                        lastWalkFailed = true;
                        return false;
                    }
                    if (!await handOff(avoid)) { log(bot, cannotLetGo(block)); return false; } // still not after the walk
                    // #665 round 2 nit 3: a pickaxe or below-floor target with no rule tool: the right tool again after the
                    // walk (it may have changed what is held), as the plugin's own mineBlock does before its dig.
                    if (!ruleTool && !avoid && (pickDug(block) || belowFloorTarget) && !(canGiveNone(block) && isHand(block))) { try { await bot.tool?.equipForBlock?.(block); } catch { /* the hand will do */ } }
                    // #697 review 1, 6: what the bot held, and the item entities there, before the dig.
                    const heldBeforeDig = allHeld();
                    const itemsBeforeDig = new Set(Object.values(bot.entities ?? {}).filter(e => e?.name === 'item').map(e => e.id));
                    await bot.dig(block);
                    if (run.aborted) return true; // broken; the gain is still counted below
                    // Soak 19 C (the lead's answer 5): the drop comes after bot.dig resolves (it resolves when the STOP is
                    // sent): wait for it and its pickup (DROP_WAIT: 1000 ms, then 1000 ms), ending on the held count rising,
                    // with no window click inside the wait; the outcome in the journal (library/drop_wait.js).
                    const gainedNow = () => Object.entries(heldByKey()).some(([k, n]) => n > (before[k] ?? 0));
                    // The lead: 300 ms for the spawn of a block whose rule can give nothing (a rare-drop collect breaks many empties).
                    const spawnMs = canGiveNone(block) ? DROP_WAIT.lowSpawnMs : DROP_WAIT.spawnMs;
                    const gaveNow = () => Object.entries(allHeld()).map(([k, n]) => [k, n - (heldBeforeDig[k] ?? 0)]).filter(([, d]) => d > 0);
                    lastDrop = await awaitDrop(bot, block, { gained: gainedNow, gave: gaveNow, target: blockType, pickup: () => pickupNearbyItems(bot), stopped: () => run.aborted || !!bot.interrupt_code, spawnMs, before: itemsBeforeDig });
                    if (lastDrop.line) console.log(lastDrop.line);
                    return true;
                }
                await bot.collectBlock.collect(block);
                return true;
            };
            // #356 review 1: a fell has its own limit (the fall and the drop wait come after the cut).
            const blockMs = Math.min(fellsTree(block) ? fellBlockMs() : CL.blockMs, CL.totalMs - (Date.now() - runStart));
            const breaking = breakIt();
            const res = await within(bot, breaking, blockMs, () => {
                cancelled = true;
                try { Promise.resolve(bot.collectBlock?.cancelTask?.()).catch(() => {}); } catch { /* best effort */ }
                try { bot.stopDigging?.(); } catch { /* best effort */ }
                stopWalking(bot);
            });
            if (res === TIMED_OUT) {
                // Let the cancelled break end before the next block (#224 review 2), at most STOP_SETTLE_MS.
                await within(bot, breaking.catch(() => {}), STOP_SETTLE_MS);
                givenUp.push(block.position.clone ? block.position.clone() : block.position);
                log(bot, `Gave up on ${block.name} at ${block.position.x}, ${block.position.y}, ${block.position.z}: ${bot.interrupt_code ? 'stopped' : `time limit of ${secsText(blockMs)} reached`}.`);
            }
            else success = res;
            // Soak 16 (C1): "Broke" only once the block is gone: a dig the server cancels resolves on mineflayer's
            // predicted air, and the server puts the block back. Not a fell (the tree comes down as one), a liquid, or
            // a stop. Kept: given up, no count.
            if (success && !isLiquid && !fellsTree(block) && block.position && !bot.interrupt_code && await lines.stillThere(bot, block)) {
                success = false;
                givenUp.push(block.position.clone ? block.position.clone() : block.position);
                log(bot, lines.notBrokenText(block));
                // #632 review 3: a kept block uses no attempt (at most CL.unreachableTargets such): the next target is tried.
                if (keptMisses < CL.unreachableTargets) { keptMisses++; i--; }
            }
            if (missed && res !== TIMED_OUT && walkMisses < CL.unreachableTargets) {
                walkMisses++;
                i--; // round 10 B: like a leaf out of reach, no attempt (at most CL.unreachableTargets)
            }
            if (unreachable && res !== TIMED_OUT) {
                // Round 9 B: three leaves out of reach used all 3 attempts, and no tree was tried.
                leafMisses++;
                i--;
                if (leafMisses === CL.unreachableLeaves)
                    log(bot, `${leafMisses} leaves were out of reach from the ground; no more leaves in this collect.`);
            }
            if (success) {
                lastWalkFailed = false;
                let gained = 1; // a block with no item (water): one per success
                if (countsItems) {
                    gained = 0;
                    for (const [key, n] of Object.entries(heldByKey())) {
                        const d = n - (before[key] ?? 0);
                        if (d > 0) {
                            gained += d;
                            gainedByKey[key] = (gainedByKey[key] ?? 0) + d;
                        }
                    }
                }
                collected += gained;
                // Round 8 A: a felled species that gave none of the item is tried last from now on
                // (this bot, every collect); one that gave some is back to normal.
                if (countsItems && fellsTree(block)) {
                    if (gained === 0) emptySpecies.add(block.name); else emptySpecies.delete(block.name);
                }
                // A rule whose yield can be 0 (a dead bush: 0-2 sticks; a leaf: 0-1): a break that gave none uses no
                // attempt, so the next is tried; never the same spot twice, and at most CL.freeMisses
                // such breaks per collect (#311 review: any other zero gain, a full inventory or a
                // missed pickup, counts as an attempt as before).
                if (canGiveNone(block) && isHand(block)) {
                    givenUp.push(block.position.clone ? block.position.clone() : block.position);
                    const low = lowYieldRule(block);
                    if (low) { lowYieldBreaks++; lowYieldNames.add(block.name); lowYieldOdds = Math.min(lowYieldOdds, low.mean); }
                    const inTime = freeMissStart === null || Date.now() - freeMissStart < freeMissMs;
                    if (gained === 0 && freeMisses < freeMissCap && inTime) { freeMissStart ??= Date.now(); freeMisses++; i--; }
                }
                if (gained === 0) {
                    // Say what it did give (round 5 A rerun: a felled spruce gave logs, and the line
                    // named only the missing stick), and that sticks are rare from felling.
                    const from = targetStart?.held ?? allBefore; // #632 review 2: from the target's own dig
                    const other = Object.entries(allHeld()).map(([key, n]) => [key, n - (from[key] ?? 0)]).filter(([, d]) => d > 0);
                    // Soak 16 (C2, C3): where the target is; what came in since the walk began, a drop that crafts into the
                    // item asked for said so (cobblestone -> 4 rocks); the walk's own digs on the way named apart (soak 15:
                    // "it gave 4 dirt piles" were the walk's dirt, not the stone's).
                    const walk = lines.walkDigsText(bot, digsFrom, block.position, targetStart?.n ?? Infinity);
                    const items = other.map(([key, d]) => { const c = lines.craftsInto(key, targets); return `${d} ${key}${c ? ` (${lines.craftsIntoText(c)})` : ''}`; }).join(', ');
                    const gave = items ? ` (it gave ${items})` : '';
                    // The walk's own gain (before the target's dig), named with its digs.
                    const walkGain = targetStart ? Object.entries(targetStart.held).map(([key, n]) => [key, n - (allBefore[key] ?? 0)]).filter(([, d]) => d > 0) : [];
                    const walked = walk ? ` The walk dug ${walk} on the way${walkGain.length ? ` (${walkGain.map(([key, d]) => `${d} ${key}`).join(', ')})` : ''}.` : '';
                    const pos = block.position ? ` at ${block.position.x}, ${block.position.y}, ${block.position.z}` : '';
                    const rare = baseType === 'stick' && fellsTree(block) ? ' A felled tree drops few sticks, often none.' : '';
                    log(bot, `Broke ${block.name}${pos}: no ${blockType} yet${gave}.${walked}${rare}`);
                    // Soak 18 S18c (E): for the journal only (soak 19's evidence), not the model's text. Soak 19 C: after a drop
                    // wait only when it saw no drop (its own line says the rest).
                    if (!lastDrop || lastDrop.outcome === 'none') console.log(`[collect] no ${blockType} yet from ${block.name}${pos}:${noYetDiagnostics(bot, block.position)}`);
                }
            }
            if (run.aborted) break;
            await autoLight(bot);
        }
        catch (err) {
            if (err.name === 'NoChests') {
                log(bot, `Failed to collect ${blockType}: Inventory full, no place to deposit.`);
                break;
            }
            else if (toolProgressionBlock(err)) {
                // #595 review 2: Tool Progression keeps the held tool from this block: said once per block name
                // in this collect (no raw "dig time … is Infinity"), the target given up; the next is tried. The
                // first such block of a name uses no attempt (no packet went out); later ones of that name do.
                const name = toolProgressionBlock(err);
                if (!tooHard.has(name)) { tooHard.add(name); log(bot, `Failed to collect ${blockType}: ${betterToolText(name, block)}`); i--; }
                if (block?.position) givenUp.push(block.position.clone ? block.position.clone() : block.position);
                if (bot.interrupt_code) break;
                continue;
            }
            else {
                log(bot, `Failed to collect ${blockType}: ${err}.`);
                if (bot.interrupt_code) break; // round 9 B: a stop makes the break throw; never the next block
                // Round 10 B: a walk with no path (the pathfinder's Timeout or NoPath) gives the target
                // up for this collect and CL.unreachableMs, and uses no attempt, at most
                // CL.unreachableTargets times: the next target is tried, not the same one again.
                if (['Timeout', 'NoPath'].includes(err?.name) && block?.position) {
                    lastWalkFailed = true;
                    givenUp.push(block.position.clone ? block.position.clone() : block.position);
                    outOfReach.set(leafKey(block.position), Date.now());
                    if (walkMisses < CL.unreachableTargets) { walkMisses++; i--; }
                }
                continue;
            }
        }
        finally {
            bot.rotnCollectTarget = null;
            bot.rotnDigHook = null; // #632 review 2: the watcher is this attempt's
        }
        
        if (bot.interrupt_code)
            break;  
    }
    // Name what was really gained when it is not just the asked-for name (a rock can be an
    // Underground Biomes rock): "Collected 3 pyrotech:rock (2 pyrotech_compat:rock_metamorphic:0, ...)".
    // A run that ended up on a tree anyway (a pile, a pickup) climbs down before it returns.
    if (!run.aborted && !bot.interrupt_code && standsOnTree(bot)) await descendFromTree(bot, run); // #340 nit 1: not after a stop
    // Gate2 B: what was picked up outside the breaks' counts (after the last one, or between two)
    // counts too; a count that went down (an item used or dropped) adds nothing.
    if (startHeld) {
        let late = 0;
        for (const [key, n] of Object.entries(heldByKey())) {
            const d = n - (startHeld[key] ?? 0) - (gainedByKey[key] ?? 0);
            if (d > 0) { late += d; gainedByKey[key] = (gainedByKey[key] ?? 0) + d; }
        }
        if (late > 0) {
            collected += late;
            lateNote = ', late pickups included'; // on the final line (#375 nit 3: no line of its own)
        }
    }
    // Sticks short (G3 round 5 A: no tree could be felled safely, 0 sticks): RotN keeps 2 planks
    // (ore:stickMat) -> 4 sticks in the inventory grid, so make the rest from held planks.
    let fromPlanks = 0;
    if (baseType === 'stick' && collected < num && !run.aborted && !bot.interrupt_code)
        fromPlanks = await sticksFromPlanks(bot, num - collected, run);
    collected += fromPlanks;
    const gainedNames = Object.entries(gainedByKey);
    const details = gainedNames.length && !(gainedNames.length === 1 && gainedNames[0][0] === blockType)
        ? ` (${gainedNames.map(([key, n]) => `${n} ${key}`).join(', ')})` : '';
    sayDeathSkips(); // #416 nit: also when the collect ended otherwise (a time limit, its attempts)
    // #632 review 1 (soak 15: "Collected 0 … (it gave 16 rocks)"): fewer than asked, and what came in crafts into the
    // item asked for (4 rocks make 1 cobble): said, with the craft.
    let craftNote = '';
    if (collected < num) {
        const hints = Object.entries(allHeld()).map(([key, n]) => [key, n - (allStart[key] ?? 0)]).filter(([, d]) => d > 0)
            .map(([key, d]) => { const c = lines.craftsInto(key, targets); return c && d >= c.per ? `${d} ${key} (${lines.craftsIntoText(c)}: !craftRecipe("${c.name}", ${Math.floor(d / c.per)}))` : null; }) // #632 re-review 1: num is the crafts
            .filter(Boolean);
        if (hints.length) craftNote = ` What came in crafts into it: ${hints.join('; ')}.`;
    }
    // Soak 18 S18b: a low-yield item says its odds, so a short collect reads as chance, not as none there.
    const oddsNote = lowYieldBreaks > 0 && Number.isFinite(lowYieldOdds)
        ? ` It drops about 1 in ${Math.max(2, Math.round(1 / lowYieldOdds))} breaks of ${[...lowYieldNames].join(', ')}: ${lowYieldBreaks} broken.` : '';
    log(bot, `Collected ${collected} ${blockType}${details}${fromPlanks ? `, ${fromPlanks} of them made from planks` : ''}${lateNote}.${craftNote}${oddsNote}`);
    bot.rotnCollectEnd = { at: Date.now(), short: collected < num, lastWalkFailed, reason: endReason };
    // Round 17 M: the memory's Collects line (memory_facts.pullCollects): what, how many, from where, why it ended.
    const collectTo = bot.entity?.position?.floored?.() ?? null;
    bot.rotnCollects = [...(bot.rotnCollects ?? []), { item: blockType, got: collected, wanted: num, reason: endReason, range, from: collectFrom, to: collectTo, at: bot.rotnCollectEnd.at }].slice(-8);
    return collected > 0;
}

/**
 * Soak 18 S18c (E; dl:150, 669, 713, 1108, 1133, 1489, 1855, 2118): 14 rock-pile breaks gave "no pyrotech:rock yet",
 * and the journal could not say why. This says how the pickup wait ended (net-forge's collectblock patch:
 * collectBlock.lastPickup {reason, ms}; none when the plugin did not wait), the item entities within 8 blocks, and
 * the block now in the cell. Diagnostics only, a console line for the journal (the fix comes after soak 19's evidence).
 */
export function noYetDiagnostics(bot, cell) {
    const parts = [];
    try {
        const p = bot.collectBlock?.lastPickup ?? null;
        parts.push(p ? `the pickup wait: ${p.reason ?? '?'}${Number.isFinite(p.ms) ? ` after ${secsText(p.ms)}` : ''}` : 'no pickup wait');
    } catch { /* no plugin */ }
    try {
        const here = bot.entity?.position;
        const near = Object.values(bot.entities ?? {}).filter(e => e?.name === 'item' && e.position && here && here.distanceTo(e.position) < 8)
            .map(e => here.distanceTo(e.position)).sort((a, b) => a - b);
        parts.push(near.length ? `items near: ${near.length}, the nearest ${near[0].toFixed(1)} blocks away` : 'items near: none');
    } catch { /* no entities */ }
    // Soak 19 C (net-forge): after bot.dig the cell reads air from the client's own prediction, whatever the server did.
    try { if (cell) { const name = bot.blockAt(cell)?.name ?? 'unloaded'; parts.push(`the cell reads ${name}${name === 'air' ? ' (the client\'s own prediction after the dig)' : ''}`); } } catch { /* no world */ }
    return parts.length ? ` (${parts.join('; ')})` : '';
}

// Per bot and item: the Dynamic Trees branch names (one per species) whose felled tree gave none of
// the item (G3 round 8 A: spruces, 0 sticks). In memory only; a restart starts fresh.
const _emptyFelled = new WeakMap();
function emptyFelled(bot, item) {
    if (!bot || typeof bot !== 'object') return new Set();
    if (!_emptyFelled.has(bot)) _emptyFelled.set(bot, new Map());
    const byItem = _emptyFelled.get(bot);
    if (!byItem.has(item)) byItem.set(item, new Set());
    return byItem.get(item);
}

/**
 * Leaves this bot walked to and could not reach from the ground (G3 round 9 B: the same three leaves
 * in five collects): position key -> time it was found out of reach. Kept for unreachableMs.
 */
const _unreachableLeaves = new WeakMap();
function unreachableLeaves(bot) {
    if (!bot || typeof bot !== 'object') return new Map();
    if (!_unreachableLeaves.has(bot)) _unreachableLeaves.set(bot, new Map());
    const byKey = _unreachableLeaves.get(bot);
    for (const [k, since] of byKey) if (Date.now() - since >= COLLECT_LIMITS.unreachableMs) byKey.delete(k); // expired
    return byKey;
}
const leafKey = (p) => `${p.x},${p.y},${p.z}`;

let collectRouting = false; // collectByRoute's own collect does not take another route

/** mineflayer's player window: the hotbar is slots 36-44. */
const HOTBAR_START = 36;

/**
 * Stop holding a tool the spec matches (rotn-data #288: a shovel of level 1+ turns dirt piles back
 * into dirt), never by throwing it away. #291 review: mineflayer's unequip('hand') tosses the held
 * stack when no hotbar or inventory slot is free. So, in order: switch to an empty hotbar slot, or
 * to one holding something else; else unequip only while an inventory slot is free. Returns
 * whether the bot no longer holds such a tool.
 */
export async function stopHolding(bot, tool) {
    return await stopHoldingWhere(bot, (item) => isToolFor(item, tool));
}

/** stopHolding for any item the predicate matches (shears, which have no tool class). */
export async function stopHoldingWhere(bot, isUnwanted) {
    if (!bot.heldItem || !isUnwanted(bot.heldItem)) return true;
    const hotbar = inv.hotbar(bot); // HOTBAR_START + i
    let i = hotbar.findIndex(it => !it);
    if (i < 0) i = hotbar.findIndex(it => !isUnwanted(it));
    if (i >= 0 && typeof bot.setQuickBarSlot === 'function') {
        bot.setQuickBarSlot(i);
        return !bot.heldItem || !isUnwanted(bot.heldItem);
    }
    if (bot.inventory?.firstEmptyInventorySlot?.() != null) {
        await bot.unequip('hand'); // a free slot: it moves the stack there, nothing is tossed
        return !bot.heldItem || !isUnwanted(bot.heldItem);
    }
    return false;
}

/** Soak 10 (W4): an item that loses durability when it breaks a block (rotn-data knows its maxDamage). */
export const wearsOnBreak = (item) => !!item && toolUsesLeft(item) !== null;

/** Shears of any mod, by name: no shears in the dump has a "shears" tool class (rotn-data #312). */
export const isShears = (item) => !!item && typeof item.name === 'string' && /shears/.test(item.name);

/** How collectByRoute crafts (tests pass their own). */
export const COLLECT_ROUTE_OPS = { craft: (...args) => craftRecipe(...args) };

/**
 * Collect an item by its hand route (rotn_sources.handRoute): collect route.per of the input for
 * each item still wanted (the inputs held count), then craft them in the inventory grid. rotn-data
 * #288: !collectBlocks("dirt") without a level-1 shovel collects dirt piles, 4 per dirt.
 */
async function collectByRoute(bot, blockType, num, route, shovelRule) {
    const before = countItem(bot, blockType);
    log(bot, `${blockType} drops itself only with ${describeTool(shovelRule.tool)}. By hand: ${route.text} `
        + `Collecting ${route.input} (${route.per} per ${blockType}) and crafting.`);
    const needInputs = Math.max(0, route.per * num - countItem(bot, route.input));
    if (needInputs > 0) {
        collectRouting = true;
        try { await collectBlock(bot, route.input, needInputs); } finally { collectRouting = false; }
    }
    const n = Math.min(num, Math.floor(countItem(bot, route.input) / route.per));
    if (n > 0 && !currentRun(bot).aborted && !bot.interrupt_code) await COLLECT_ROUTE_OPS.craft(bot, route.gives, n);
    const gained = Math.max(0, countItem(bot, blockType) - before);
    log(bot, `Collected ${gained} ${blockType}${gained ? ` (crafted from ${route.input})` : ''}.`);
    return gained > 0;
}

/** Held planks (ore:stickMat) by kind: { "planks:1": 3, ... }. A stick takes 2 of one kind. */
function planksByKind(bot) {
    const names = oreMemberNames('stickMat');
    const byKind = {};
    for (const item of bot.inventory.items()) {
        if (!names.some(name => itemMatches(item, name))) continue;
        const key = inventoryKey(item) ?? item.name;
        byKind[key] = (byKind[key] ?? 0) + item.count;
    }
    return byKind;
}

/**
 * A plank (a stickMat member) that a held log makes in the 2x2 grid now, or null (rotn-data #278:
 * vanilla logs need a table, but mangrove, Pam's maple, cinnamon and paperbark, twilight oak, tower
 * wood and End logs do not). Only recipes made of logs, so planks are never turned into other planks.
 */
export function gridPlanksReady(bot, logNames = oreMemberNames('logWood')) {
    const isLog = (name) => { const p = parseName(name); return !!p && logNames.some(n => itemMatches({ name: p.name, metadata: p.meta ?? 0 }, n)); };
    for (const name of oreMemberNames('stickMat')) {
        const way = craftNeeds(bot, name);
        if (way?.ready && !way.requiresTable && way.inputs.length > 0
            && way.inputs.every(i => i.kinds.length > 0 && i.kinds.every(k => isLog(k.name)))) return name;
    }
    return null;
}

/** A crafting table placed within 16 blocks, or one held. */
const tableAtHand = (bot) => countItem(bot, 'crafting_table') > 0 || !!world.getNearestBlock(bot, 'crafting_table', 16);

/**
 * Held planks by kind that sticks may use: before the bot has a table (none near or held), one plank
 * of the most-held kind is kept for it (round 5 A rerun; the lead's Hit With Axe path).
 */
function sparePlanksByKind(bot) {
    const byKind = planksByKind(bot);
    if (tableAtHand(bot)) return byKind;
    const most = Object.entries(byKind).sort((a, b) => b[1] - a[1])[0];
    if (most) byKind[most[0]] -= 1;
    return byKind;
}

/** The sticks crafts the held planks allow: 2 of one kind each, never a mixed pair (#268 follow-up 3). */
export const stickCraftsHeld = (bot) => Object.values(sparePlanksByKind(bot)).reduce((n, c) => n + Math.floor(Math.max(0, c) / 2), 0);

/**
 * Sticks short (G3 round 5 A: no tree could be felled safely): make `need` sticks from held planks,
 * 2 planks of one kind giving 4 (RotN keeps it, in the inventory grid). Without a pair of one kind,
 * held logs (ore:logWood) are made into planks first (#268 follow-up 2), but only with a crafting
 * table near or held: every RotN log -> planks recipe is a 3-high column (rotn-data; round 5 A
 * rerun: "Crafting planks requires a crafting table"). Bounded rounds, each must make progress.
 * Returns the sticks made.
 */
export async function sticksFromPlanks(bot, need, run = currentRun(bot), rounds = 4, axeOps = AXE_CHOP_OPS) {
    const logNames = oreMemberNames('logWood');
    const logsHeld = () => logNames.reduce((n, name) => n + countItem(bot, name), 0);
    const planksHeld = () => Object.values(planksByKind(bot)).reduce((n, c) => n + c, 0);
    let made = 0;
    let gridFailed = false;
    for (let r = 0; r < rounds && made < need && !run.aborted && !bot.interrupt_code; r++) {
        const crafts = Math.ceil((need - made) / 4);
        const pairs = stickCraftsHeld(bot);
        if (pairs === 0) {
            // No table: a log whose planks recipe is 2x2 is crafted first (rotn-data #278).
            const grid = !gridFailed && !tableAtHand(bot) ? gridPlanksReady(bot, logNames) : null;
            if (grid) {
                const before = planksHeld();
                log(bot, `Making ${grid} from your logs in the 2x2 grid (these logs need no crafting table).`);
                await craftRecipe(bot, grid, 1);
                if (planksHeld() > before) continue;
                log(bot, `Could not make ${grid} from your logs (the reason is above).`);
                gridFailed = true;
            }
            // No table near or held: Hit With Axe with any axe of level 0 or more (the lead's
            // decision, rotn-data #272): a placed log gives 1 plank (2 uses), a placed plank 2 sticks.
            if (!tableAtHand(bot)) {
                if (allowedTool(bot, AXE_ANY)) { made += await sticksByAxe(bot, need - made, run, axeOps); break; }
                if (logsHeld() === 0 && planksHeld() === 0) break;
                // Said once, with what to do instead, so the model does not retry the same command
                // (#270 review 1; round 5 A rerun: "Crafting planks requires a crafting table").
                log(bot, 'Not making planks: in RotN most logs (all vanilla ones) become planks only at a crafting table, and there is none near or held, and you hold no axe to chop them (place a log or plank and use the axe on it). Get a crude axe or a table first. Until then, River Cane or bamboo (picked by hand) work as sticks for the crude axe and the Crafting Tools.');
                break;
            }
            if (logsHeld() === 0) break;
            const before = planksHeld();
            log(bot, `Making planks from logs for sticks.`);
            await craftRecipe(bot, 'planks', Math.ceil(crafts / 2)); // 1 log: 4 planks in vanilla; another round if fewer
            if (planksHeld() <= before) {
                log(bot, 'Could not make planks from your logs (the reason is above); not trying again in this collect.');
                break;
            }
            continue;
        }
        const before = countItem(bot, 'stick');
        const left = need - made;
        log(bot, `Making the other ${left} stick${left === 1 ? '' : 's'} from planks (2 planks of one kind give 4).`);
        await craftRecipe(bot, 'stick', Math.min(crafts, pairs));
        const got = Math.max(0, countItem(bot, 'stick') - before);
        if (got === 0) {
            log(bot, 'Could not make sticks from your planks (the reason is above); not trying again in this collect.');
            break;
        }
        made += got;
    }
    return made;
}

/** Any axe of level 0 or more: the crude, flint or stone axe (rotn-data #272: Hit With Axe). */
export const AXE_ANY = { type: 'axe', minLevel: 0 };

/**
 * Bounds for Hit With Axe: axe clicks in all, time, the wait per click and for drops. reserve: the
 * uses each axe keeps (#274 review 1: the Crafting Tools need the same crude axe, often worn from
 * felling). cleanupMs: breaking a placed block back on an early exit.
 */
export const AXE_CHOP_LIMITS = { clicks: 8, totalMs: 90_000, settleMs: 1500, pickupMs: 5000, dropRadius: 3, reserve: 1, cleanupMs: 5000 };

/**
 * Hit With Axe (rotn-data #272; the lead's decision for round 5 A rerun: the path to sticks before
 * a table exists). Place a block and use (right-click) any axe of level 0 or more on it: a log is
 * debarked on the first click (+1 bark) and gives 1 plank on the second; a plank gives 2 sticks.
 * Each click costs 1 axe use, and the drop lands one block toward the bot. Planks are made from
 * held logs; before the bot has a table, one plank is kept for it. Bounded by AXE_CHOP_LIMITS:
 * a log or plank is chopped only when an axe has its uses and still keeps `reserve` (#274 review 1).
 * Gives up with a reason when there is no axe, nothing to chop, or a click changes nothing. Every
 * exit after a placement breaks the block back by hand and picks up the drops (#274 review 3).
 * ops.place(bot, name) places the item near the bot and returns the block (or null); ops.pickup
 * picks up the drops around a position; ops.takeBack breaks a placed block. Returns the sticks gained.
 */
export async function sticksByAxe(bot, need, run = currentRun(bot), ops = AXE_CHOP_OPS, limits = {}) {
    const L = { ...AXE_CHOP_LIMITS, ...limits };
    const O = { ...AXE_CHOP_OPS, ...ops };
    const start = Date.now();
    const left = () => L.totalMs - (Date.now() - start);
    const sticks = () => countItem(bot, 'stick');
    const first = sticks();
    if (!allowedTool(bot, AXE_ANY)) {
        log(bot, 'Not making sticks with an axe: you hold no axe (a crude, flint or stone axe works).');
        return 0;
    }
    // The axe for `uses` more clicks that still keeps L.reserve: the one with the most uses left.
    const usesLeft = (a) => toolUsesLeft(a) ?? Infinity; // unknown: only the click cap bounds it
    const axeFor = (uses) => allowedTools(bot, AXE_ANY).filter(a => usesLeft(a) - uses >= L.reserve)
        .sort((a, b) => usesLeft(b) - usesLeft(a))[0] ?? null;
    const keepAxe = (what, uses) => {
        const most = Math.max(...allowedTools(bot, AXE_ANY).map(usesLeft));
        log(bot, `Keeping the axe for the Crafting Tools: it has ${most} use${most === 1 ? '' : 's'} left, and chopping a ${what} takes ${uses}; stopping.`);
    };
    const logNames = oreMemberNames('logWood');
    const heldLog = () => bot.inventory.items().find(i => logNames.some(n => itemMatches(i, n))) ?? null;
    const plankNames = oreMemberNames('stickMat');
    const plankCount = () => bot.inventory.items().filter(i => plankNames.some(n => itemMatches(i, n))).reduce((n, i) => n + i.count, 0);
    const sparePlank = () => {
        const kind = Object.entries(sparePlanksByKind(bot)).find(([, n]) => n > 0)?.[0];
        return kind ? bot.inventory.items().find(i => (inventoryKey(i) ?? i.name) === kind) ?? null : null;
    };
    const stopped = () => run.aborted || !!bot.interrupt_code;
    // Every exit after a placement (#274 review 3): break what is left of the block back by hand
    // (not with the axe: its uses are kept), then pick the drops up. Bounded; when the command was
    // stopped or timed out, the block is still broken back, but there is no walk after the drops.
    const cleanUp = async (pos) => {
        const rest = bot.blockAt(pos);
        if (rest && rest.name !== 'air' && rest.boundingBox !== 'empty') {
            try {
                const res = await within(bot, O.takeBack(bot, rest), L.cleanupMs, () => { try { bot.stopDigging?.(); } catch { /* best effort */ } });
                if (res === TIMED_OUT) log(bot, bot.interrupt_code ? `Stopped before the placed ${rest.name} was broken back.` : `Could not break the placed ${rest.name} back within ${secsText(L.cleanupMs)}.`);
            } catch (err) {
                log(bot, `Could not break the placed ${rest.name} back (${safeError(err)}).`);
            }
        }
        if (stopped()) { log(bot, `Stopped; the drops are left near ${pos}.`); return; }
        await O.pickup(bot, pos, L);
    };
    let clicks = 0;
    // Place `item`, click it with the axe up to maxClicks times while it changes, then clean up;
    // true when `gained()` rose.
    const chop = async (item, gained, maxClicks) => {
        const name = inventoryKey(item) ?? item.name;
        const block = await O.place(bot, name);
        if (!block) { log(bot, `Could not place ${name} to chop it with the axe.`); return false; }
        const pos = block.position;
        const before = gained();
        let ok = true;
        try {
            for (let i = 0; i < maxClicks && clicks < L.clicks && left() > 0 && !stopped(); i++) {
                const now = bot.blockAt(pos);
                if (!now || now.name === 'air') break;
                if (!allowedTool(bot, AXE_ANY)) { log(bot, 'Your axe broke; stopping.'); ok = false; break; }
                const axe = axeFor(1);
                if (!axe) { keepAxe(now.name, 1); ok = false; break; }
                await bot.equip(axe, 'hand');
                await bot.lookAt(pos.offset(0.5, 0.5, 0.5));
                const was = `${now.name}:${now.metadata}`;
                await bot.activateBlock(now);
                clicks++;
                let after = null;
                for (const until = Date.now() + Math.min(L.settleMs, Math.max(0, left())); ;) {
                    after = bot.blockAt(pos);
                    if (!after || `${after.name}:${after.metadata}` !== was || Date.now() >= until) break;
                    await new Promise(r => setTimeout(r, 100));
                }
                if (after && `${after.name}:${after.metadata}` === was) {
                    log(bot, `Using the axe on the placed ${now.name} changed nothing; stopping.`);
                    ok = false;
                    break;
                }
            }
        } finally {
            await cleanUp(pos);
        }
        return ok && !stopped() && gained() > before;
    };
    while (sticks() - first < need && clicks < L.clicks && left() > 0 && !stopped()) {
        if (!allowedTool(bot, AXE_ANY)) { log(bot, 'Your axe broke; stopping.'); break; }
        const short = need - (sticks() - first);
        // 2 planks of one kind make 4 sticks with no axe use: craft them in the inventory grid.
        if (stickCraftsHeld(bot) > 0) {
            const before = sticks();
            await craftRecipe(bot, 'stick', Math.min(Math.ceil(short / 4), stickCraftsHeld(bot)));
            if (sticks() <= before) break;
            continue;
        }
        const plank = sparePlank();
        // A spare plank: chop it when 2 sticks will do, or when there is no log to pair it with.
        if (plank && (short <= 2 || !heldLog())) {
            if (!axeFor(1)) { keepAxe('plank', 1); break; }
            log(bot, `Chopping a placed ${inventoryKey(plank) ?? plank.name} with the axe for 2 sticks.`);
            if (!(await chop(plank, sticks, 1))) break;
            continue;
        }
        const wood = heldLog();
        if (!wood) {
            log(bot, `No logs${plankCount() ? ' or spare planks (one is kept for the crafting table)' : ' or planks'} to chop with the axe.`);
            break;
        }
        if (!axeFor(2)) { keepAxe('log', 2); break; }
        log(bot, `Chopping a placed ${inventoryKey(wood) ?? wood.name} with the axe for a plank (2 uses).`);
        if (!(await chop(wood, plankCount, 2))) break;
    }
    if (clicks >= L.clicks && sticks() - first < need) log(bot, `Stopped chopping: ${L.clicks} axe uses in this collect.`);
    else if (left() <= 0) log(bot, `Stopped chopping: time limit of ${secsText(L.totalMs)} reached.`);
    return Math.max(0, sticks() - first);
}

/**
 * Where to place a block to chop it (#274 review 4): an empty cell 1.5 to 3 blocks from the bot
 * (in reach, never its own cell), on firm ground (not leaves, a branch, a liquid or a hazard),
 * with no liquid or hazard within 1 block, and no ledge beside it: each side is solid or has firm
 * ground under it, so the drop (it lands one block toward the bot) stays up here. Nearest first;
 * the bot's own level before one up or down. Null when there is none.
 */
export function chopSpot(bot, maxDist = 3) {
    const me = bot.entity.position;
    const feet = new Vec3(Math.floor(me.x), Math.floor(me.y), Math.floor(me.z));
    const spots = [];
    for (let dx = -maxDist; dx <= maxDist; dx++) {
        for (let dz = -maxDist; dz <= maxDist; dz++) {
            const h = Math.hypot(dx, dz);
            if (h < 1.5 || h > maxDist) continue;
            for (const dy of [0, -1, 1]) {
                const p = feet.offset(dx, dy, dz);
                if (chopSpotOk(bot, p)) spots.push({ p, d: h + Math.abs(dy) });
            }
        }
    }
    spots.sort((a, b) => a.d - b.d);
    return spots[0]?.p ?? null;
}

/** chopSpot's test for one cell. */
export function chopSpotOk(bot, p) {
    const cell = bot.blockAt(p);
    if (!cell || cell.boundingBox !== 'empty' || isUnsafeBlock(bot, cell)) return false;
    if (!isFirmGround(bot, bot.blockAt(p.offset(0, -1, 0)))) return false;
    for (let x = -1; x <= 1; x++) {
        for (let y = -1; y <= 1; y++) {
            for (let z = -1; z <= 1; z++) {
                const b = bot.blockAt(p.offset(x, y, z));
                if (!b || isUnsafeBlock(bot, b)) return false;
            }
        }
    }
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const side = bot.blockAt(p.offset(x, 0, z));
        if (side.boundingBox === 'empty' && !isFirmGround(bot, bot.blockAt(p.offset(x, -1, z)))) return false;
    }
    return true;
}

/** Place an item at a chopSpot; the block, or null. */
async function placeNear(bot, name) {
    const pos = chopSpot(bot);
    if (!pos) {
        log(bot, 'No safe spot near you to place it on: it needs firm ground 2-3 blocks away (not leaves), no liquid or hazard beside it, and no ledge.');
        return null;
    }
    await placeBlock(bot, name, pos.x, pos.y, pos.z);
    const b = bot.blockAt(pos);
    return b && b.name !== 'air' ? b : null;
}

/** Break a placed block back by hand (#274 review 3): the axe's uses are kept for the Crafting Tools. */
async function takeBackByHand(bot, block) {
    if (bot.heldItem && typeof bot.unequip === 'function') await bot.unequip('hand');
    await bot.dig(block, true);
}

/** Walk to the items near pos (the drops of an axe click) that lie on firm ground, bounded. */
async function pickUpNear(bot, pos, L = AXE_CHOP_LIMITS) {
    const start = Date.now();
    const tried = new Set();
    while (Date.now() - start < L.pickupMs && !bot.interrupt_code) {
        const item = Object.values(bot.entities ?? {}).find(e => e?.name === 'item' && e.position && !tried.has(e.id ?? e)
            && e.position.distanceTo(pos) <= L.dropRadius && itemOnGround(bot, e));
        if (!item) break;
        tried.add(item.id ?? item);
        const p = item.position;
        await within(bot, goToGoal(bot, new pf.goals.GoalNear(p.x, p.y, p.z, 1), { canDig: false }),
            Math.max(0, L.pickupMs - (Date.now() - start)), () => stopWalking(bot));
        await new Promise(r => setTimeout(r, 250));
    }
}

export const AXE_CHOP_OPS = { place: placeNear, pickup: pickUpNear, takeBack: takeBackByHand };

/**
 * The item-pickup reflex (soak 3, rotn-v0.1.5): no item within DEATH_SPOT_RADIUS (horizontally) of
 * a death spot from the last COLLECT_LIMITS.deathSpotMs (collectBlocks' rule: a player zombie rose
 * there and never leaves), none while a hostile mob (one the shelter fight would hit) is within
 * hostileRange of the item or of the bot, and none while threatPlan has an animal provoked by a hit
 * (#463 nit: a bull, a herd). saidKeptMs: the reflex's one line per item is remembered this long at
 * most (longer than an item lives: Corpse Complex's 600 s, vanilla's 300 s).
 */
export const ITEM_PICKUP = { hostileRange: 12, saidKeptMs: 15 * 60_000 };

/** Why the item-pickup reflex leaves this item alone now, or null. */
export function itemPickupRefusal(bot, item, now = Date.now()) {
    const p = item?.position;
    if (!p) return null;
    const spots = typeof bot?.rotnDeathSpots === 'function' ? bot.rotnDeathSpots(now) : [];
    const spot = spots.find(s => s?.pos && now - s.at < COLLECT_LIMITS.deathSpotMs
        && sameDimension(bot, s.dimension)
        && Math.hypot(p.x - s.pos.x, p.z - s.pos.z) <= DEATH_SPOT_RADIUS);
    if (spot) return `within ${DEATH_SPOT_RADIUS} blocks of where you died recently (a player zombie rises there and never leaves)`;
    const here = bot?.entity?.position;
    const mob = Object.values(bot?.entities ?? {}).find(e => e && e !== bot.entity && e.position && shelterEnemy(e)
        && (e.position.distanceTo(p) <= ITEM_PICKUP.hostileRange || (here && e.position.distanceTo(here) <= ITEM_PICKUP.hostileRange)));
    if (mob) return `a ${mob.name} is within ${ITEM_PICKUP.hostileRange} blocks`;
    const plan = threatPlan(bot, { now });
    if (plan && (plan.why.startsWith('provoked') || plan.why === 'a herd fights back')) {
        return `a ${plan.from?.name ?? 'mob'} near fights back after a hit (${plan.why})`;
    }
    return null;
}

export async function pickupNearbyItems(bot, { allow = null } = {}) {
    /**
     * Pick up all nearby items.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {{allow?: (item: Entity) => boolean}} options, allow: only items it accepts (checked
     * before each walk; the item-pickup reflex passes itemPickupRefusal).
     * @returns {Promise<boolean>} true if the items were picked up, false otherwise.
     * @example
     * await skills.pickupNearbyItems(bot);
     **/
    const distance = 8;
    // Only items on firm ground: one lying on leaves or a branch would lead the bot up into the
    // tree (G3 round 4 B). Never dig on the way (the no-dig movements were lost in goToGoal).
    // Round 10 B: a walk to an item with no path threw the pathfinder's Timeout out of here, and
    // collectBlock lost the attempt ("Failed to collect stick: Timeout: Took to long to decide path
    // to goal!", then "Collected 0 stick."). Such an item is skipped; the pickups go on.
    const skipped = new Set();
    const getNearestItem = bot => bot.nearestEntity(entity => entity.name === 'item' && bot.entity.position.distanceTo(entity.position) < distance
        && !skipped.has(entity) && itemOnGround(bot, entity) && (!allow || allow(entity)));
    let nearestItem = getNearestItem(bot);
    let pickedUp = 0;
    while (nearestItem && !bot.interrupt_code) { // #340 nit 3: a stop ends the pickups
        try {
            await goToGoal(bot, new pf.goals.GoalFollow(nearestItem, 1), { canDig: false });
        } catch (err) {
            const p = nearestItem.position;
            log(bot, `Could not walk to the item at ${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)} (${err?.message ?? err}); skipping it.`);
            skipped.add(nearestItem);
            nearestItem = getNearestItem(bot);
            continue;
        }
        await new Promise(resolve => setTimeout(resolve, 200));
        let prev = nearestItem;
        nearestItem = getNearestItem(bot);
        if (prev === nearestItem) {
            break;
        }
        pickedUp++;
    }
    log(bot, `Picked up ${pickedUp} items.`);
    return true;
}


/**
 * Soak 11 (H1, the lead): 22:08:51 the hunt killed a doe cottontail and ended at once; the model's next
 * command started, and nothing showed whether the meat was picked up (the night began with 0 food).
 * After a kill: wait up to maxMs for the drop within radius of where the animal died, pick up what
 * lies there (the pickup refusals hold: a death spot, a hostile near), and say what came in.
 * Returns { picked: [{name, count}], seen, refused } (seen: drops within radius; refused: a reason).
 */
// pickup: null for pickupNearbyItems (the tests set their own, as they set HUNT).
export const KILL_DROPS = { radius: 4, maxMs: 3000, settleMs: 300, step: 100, pickup: null };
/** The inventory by name (items(): what a pickup lands in), for a kill's gain. */
export function killCounts(bot) {
    const m = new Map();
    for (const i of bot?.inventory?.items?.() ?? []) m.set(i.name, (m.get(i.name) ?? 0) + i.count);
    return m;
}
const gainSince = (before, after) => [...after].filter(([name, n]) => n > (before.get(name) ?? 0)).map(([name, n]) => ({ name, count: n - (before.get(name) ?? 0) }));
export async function pickupKillDrops(bot, at, { radius = KILL_DROPS.radius, maxMs = KILL_DROPS.maxMs, settleMs = KILL_DROPS.settleMs, step = KILL_DROPS.step, pickup = KILL_DROPS.pickup ?? pickupNearbyItems, since = null } = {}) {
    const near = (e) => e?.name === 'item' && !!e.position && !!at && e.position.distanceTo(at) <= radius;
    const drops = () => Object.values(bot.entities ?? {}).filter(near);
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    for (let waited = 0; waited < maxMs && !drops().length && !bot.interrupt_code; waited += step) await sleep(step);
    // Soak 16 (the hog): no drop left to see, but it came in already (picked up at once, standing over it).
    if (!drops().length) return { picked: since ? gainSince(since, killCounts(bot)) : [], seen: 0, refused: null };
    await sleep(settleMs); // the rest of the drop
    const seen = drops().length;
    let refused = null;
    const allow = (e) => {
        if (!near(e)) return false;
        const why = itemPickupRefusal(bot, e);
        if (why) refused ??= why;
        return !why;
    };
    const before = since ?? killCounts(bot);
    try { await pickup(bot, { allow }); } catch { /* the line says what came in */ }
    const picked = gainSince(before, killCounts(bot));
    return { picked, seen, refused };
}
/** H1: the hunt's line after a kill: what was picked up, or why nothing was. */
export function killDropsText(r, radius = KILL_DROPS.radius, maxMs = KILL_DROPS.maxMs) {
    if (!r) return 'the drop not checked';
    if (r.picked.length) return `picked up ${r.picked.map(p => `${p.count} ${p.name}`).join(', ')}`;
    if (!r.seen) return `no drop seen within ${radius} blocks in ${waitText(maxMs)}`; // #587 nit 1, one helper
    return `${r.seen} drop${r.seen === 1 ? '' : 's'} left: ${r.refused ?? 'not picked up'}`;
}

/** Bounds for climbing down from a tree and for breaking leaves from the ground (G3 round 4 B). */
export const TREE_SAFETY = { descendMs: 20_000, leafWalkMs: 20_000, leafReach: 4 };

/**
 * CX23 soak (rotn-v0.1.3): the world spawn was in a giant spruce's canopy (y 80, the ground ~64), so
 * every respawn stood on leaves with no walk down (all drops over 3): no shelter, no hole, the night
 * in the open. When there is no walk down, the bot digs the leaf under it by hand, one at a time,
 * never a branch or a trunk shell. Each such fall is at most MAX_SAFE_DROP, except one larger drop
 * as a last resort, and only when health stays at least minHealthAfterDrop (1.12 fall damage: one
 * per block over 3). At most maxDigs leaves.
 */
export const CANOPY_DESCENT = { maxDigs: 40, minHealthAfterDrop: 10, landMs: 2000, shiftRadius: 6, shiftTries: 4, shiftMs: 10_000 };

/**
 * Off a tree, safely (G3 round 4 B): walk to the nearest place on firm ground (not leaves, not a
 * branch) with fall-safe movements: no drop over 3 blocks, no broken branch, no tower, no parkour.
 * Leaves may be dug on the way down. The walk is bounded by TREE_SAFETY.descendMs. When there is no
 * such walk, it digs down through the leaves under it (digDownThroughLeaves: falls of 3 or less,
 * and one larger drop as the last resort while health stays at least 10). `run`: the caller's run
 * token; aborting it ends the dig too (#415 review 1). Returns true when the bot is off the tree;
 * false leaves it where it is.
 */
export async function descendFromTree(bot, run = currentRun(bot)) {
    if (!standsOnTree(bot)) return true;
    bot.rotnTreeWhy = null;
    // Soak 17 T: guarded with no floor of its own: the way down from a tree is as deep as the tree (the collect floor,
    // during a collect, still applies).
    const moves = guardedMovements(bot, { floorY: null });
    moves.allow1by1towers = false;
    moves.allowParkour = false;
    moves.scafoldingBlocks = [];
    const ground = new pf.goals.Goal();
    // Firm ground below, and not standing in a liquid or a hazard (#259).
    ground.isEnd = (node) => isFirmGround(bot, bot.blockAt(new Vec3(node.x, node.y - 1, node.z)))
        && !isUnsafeBlock(bot, bot.blockAt(new Vec3(node.x, node.y, node.z)));
    log(bot, 'You are up on a tree; climbing down to the ground (at most 3 blocks per drop).');
    bot.pathfinder.setMovements(moves);
    try { await within(bot, bot.pathfinder.goto(ground), TREE_SAFETY.descendMs, () => stopWalking(bot)); }
    catch { /* no path: checked below */ }
    if (run.aborted) return !standsOnTree(bot);
    let down = !standsOnTree(bot) || await digDownThroughLeaves(bot, run);
    // Soak 5 (the spawn tree): no column under the bot to dig down: walk on the canopy (no dig, no
    // drop over 3) to one that has one, and dig down there.
    if (!down && !run.aborted && !bot.interrupt_code) down = await shiftToLeafColumn(bot, run);
    if (!down && !run.aborted) {
        const why = bot.rotnTreeWhy ? ` Last: ${bot.rotnTreeWhy}` : '';
        log(bot, `Found no safe way down from the tree (no walk with falls of 3 or less, and no leaves it could dig down through); staying put.${why}`);
    }
    return down;
}

/** A refusal in the climb down: logged, and kept as bot.rotnTreeWhy for the journal (soak 5). */
function treeRefusal(bot, text) {
    log(bot, text);
    bot.rotnTreeWhy = text.replace(/\.$/, '');
    return false;
}

/**
 * Soak 5: whether the bot, standing on the leaves block at leafPos, can dig down from there to firm
 * ground by digDownThroughLeaves' rules: only leaves in the column (never a branch or a trunk
 * shell), each fall at most MAX_SAFE_DROP but one, which must leave at least minHealthAfterDrop,
 * and never a landing in a liquid or a hazard.
 */
export function leafColumnOk(bot, leafPos, health = bot.health ?? 0) {
    let y = leafPos.y, big = false, hp = health;
    for (let i = 0; i <= CANOPY_DESCENT.maxDigs; i++) {
        const land = firstBelow(bot, new Vec3(leafPos.x, y, leafPos.z), 64);
        if (!land || isUnsafeBlock(bot, land.block)) return false;
        const fall = land.depth;
        if (fall > MAX_SAFE_DROP) {
            if (big || hp - (fall - MAX_SAFE_DROP) < CANOPY_DESCENT.minHealthAfterDrop) return false;
            big = true;
            hp -= fall - MAX_SAFE_DROP;
        }
        if (isFirmGround(bot, land.block)) return true;
        if (!isLeafBlock(land.block) || isBranch(land.block) || isTrunkShell(land.block)) return false;
        y = land.block.position.y;
    }
    return false;
}

/**
 * Soak 5: places on the canopy within CANOPY_DESCENT.shiftRadius where the bot could stand on leaves
 * (its 1x2 space free) over a column leafColumnOk accepts, nearest first.
 */
export function leafColumnSpots(bot) {
    const here = bot.entity.position.floored();
    const r = CANOPY_DESCENT.shiftRadius;
    const free = (p) => { const b = bot.blockAt(p); return !b || b.boundingBox === 'empty' && !isUnsafeBlock(bot, b); };
    const spots = [];
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -2; dy <= 1; dy++) {
        if (!dx && !dz) continue;
        const stand = here.offset(dx, dy, dz);
        const under = bot.blockAt(stand.offset(0, -1, 0));
        if (!isLeafBlock(under) || isBranch(under) || isTrunkShell(under)) continue;
        if (!free(stand) || !free(stand.offset(0, 1, 0))) continue;
        if (leafColumnOk(bot, under.position)) spots.push(stand);
    }
    return spots.sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
}

/** Soak 5: walk on the canopy (fall-safe, no dig, no tower, no parkour) to a leafColumnSpots place, then dig down there. */
async function shiftToLeafColumn(bot, run) {
    const spots = leafColumnSpots(bot).slice(0, CANOPY_DESCENT.shiftTries);
    if (!spots.length) {
        const text = `no leaves within ${CANOPY_DESCENT.shiftRadius} blocks to dig down through either`;
        log(bot, `Found ${text}.`);
        bot.rotnTreeWhy = bot.rotnTreeWhy ? `${bot.rotnTreeWhy}; ${text}` : text;
        return false;
    }
    for (const spot of spots) {
        if (run.aborted || bot.interrupt_code) return false;
        const moves = guardedMovements(bot, { floorY: null }); // soak 17 T (no digging: over the canopy)
        moves.canDig = false;
        moves.allow1by1towers = false;
        moves.allowParkour = false;
        moves.scafoldingBlocks = [];
        bot.pathfinder.setMovements(moves);
        log(bot, `Walking over the canopy to ${spot.x}, ${spot.y}, ${spot.z} to dig down through the leaves there.`);
        try { await within(bot, bot.pathfinder.goto(new pf.goals.GoalBlock(spot.x, spot.y, spot.z)), CANOPY_DESCENT.shiftMs, () => stopWalking(bot)); }
        catch { /* checked below */ }
        if (run.aborted) return false;
        if (!bot.entity.position.floored().equals(spot)) continue;
        if (await digDownThroughLeaves(bot, run)) return true;
        if (!standsOnTree(bot)) return true;
    }
    return false;
}

/**
 * Down from a canopy with no walk down (CANOPY_DESCENT): dig the leaf under the feet by hand and
 * fall onto what is below it; again while the bot is on a tree. Stops at a branch or trunk shell
 * under it (breaking one fells the tree), a landing that is a liquid or a hazard, nothing below, a
 * drop over MAX_SAFE_DROP after the one last-resort drop is used or that would leave the bot with
 * less than minHealthAfterDrop health, a stop, or maxDigs leaves. Returns whether it is off the tree.
 * Soak 5: a block lower than a full cube in the bot's own cell (a snow layer on the leaves) is dug
 * first, and a bot on the edge of the leaves over an open cell never steps off into a fall over 3.
 * Each refusal is kept as bot.rotnTreeWhy.
 */
export async function digDownThroughLeaves(bot, run = currentRun(bot)) {
    let bigDrop = false;
    for (let i = 0; i < CANOPY_DESCENT.maxDigs && standsOnTree(bot); i++) {
        if (run.aborted || bot.interrupt_code) return false;
        // Soak 5 (01:42:51): resting on the edge of the leaves, the middle of the cell over an open
        // drop: centring would step off into it.
        const cell = bot.entity.position.floored();
        const under = bot.blockAt(cell.offset(0, -1, 0));
        if (!under || under.boundingBox === 'empty' && !isUnsafeBlock(bot, under)) {
            const land = firstBelow(bot, cell, 64);
            const fall = land ? land.depth - 1 : Infinity;
            if (fall > MAX_SAFE_DROP) return treeRefusal(bot, `Not digging down: the middle of your cell is open below (a fall of ${Number.isFinite(fall) ? fall : 'over 64'} blocks); not stepping off.`);
        }
        // #415 review 2: standsOnTree looks at the block under the centre only; a bot off the
        // middle of its cell may stand on the next block too, and would not fall. Sneak to the middle.
        await centreOnCell(bot, run);
        if (run.aborted || bot.interrupt_code) return false;
        const feet = bot.entity.position.floored();
        // Soak 5 (00:16): the bot at 83.50 rested on a lower block in its own cell; that one first.
        const support = supportBlock(bot);
        if (support?.position && support.position.y === feet.y) {
            if (isBranch(support) || isTrunkShell(support))
                return treeRefusal(bot, `Not digging down: you stand on ${support.name} (a branch or trunk would fell the tree).`);
            try { await bot.dig(support, true); }
            catch (err) {
                if (run.aborted) return false;
                return treeRefusal(bot, `Could not dig the ${support.name} you stand on (${safeError(err)}).`);
            }
            for (let waited = 0; bot.entity.position.y > feet.y + 0.01 && waited < CANOPY_DESCENT.landMs && !run.aborted; waited += 50)
                await new Promise(resolve => setTimeout(resolve, 50));
            if (run.aborted) return false;
            if (bot.entity.position.y > feet.y + 0.01)
                return treeRefusal(bot, `Not digging down further: you did not settle after digging the ${support.name} (you stand at ${bot.entity.position.y.toFixed(2)}).`);
            continue;
        }
        const below = bot.blockAt(feet.offset(0, -1, 0));
        if (!isLeafBlock(below) || isBranch(below) || isTrunkShell(below)) {
            return treeRefusal(bot, `Not digging down: ${below?.name ?? 'nothing'} is under you, not leaves (a branch or trunk would fell the tree).`);
        }
        // Where the bot lands once that leaf is gone: on the first block below it.
        const land = firstBelow(bot, below.position, 64);
        if (!land) return treeRefusal(bot, 'Not digging down: no ground below the leaves.');
        if (isUnsafeBlock(bot, land.block)) {
            return treeRefusal(bot, `Not digging down: it would land in ${land.block.name} at ${land.block.position.x}, ${land.block.position.y}, ${land.block.position.z}.`);
        }
        const drop = land.depth; // the fall, in blocks
        if (drop > MAX_SAFE_DROP) {
            const after = (bot.health ?? 0) - (drop - MAX_SAFE_DROP);
            if (bigDrop || after < CANOPY_DESCENT.minHealthAfterDrop) {
                return treeRefusal(bot, `Not digging down: a fall of ${drop} blocks would leave you ${after} health (at least ${CANOPY_DESCENT.minHealthAfterDrop}, and only one such drop).`);
            }
            bigDrop = true;
            log(bot, `Digging down through the leaves: one fall of ${drop} blocks as the last resort (health ${bot.health} -> about ${after}).`);
        }
        try {
            await bot.dig(below, true);
        } catch (err) {
            if (run.aborted) return false;
            return treeRefusal(bot, `Could not dig the leaves under you (${safeError(err)}).`);
        }
        // Wait for the landing (the bot falls once the leaf is gone).
        const landY = land.block.position.y + 1;
        for (let waited = 0; bot.entity.position.y > landY + 0.01 && waited < CANOPY_DESCENT.landMs && !run.aborted; waited += 50)
            await new Promise(resolve => setTimeout(resolve, 50));
        if (run.aborted) return false;
        // #415 review 2: it must really be down there; still up means it stands on something else.
        if (bot.entity.position.y > landY + 0.01) {
            return treeRefusal(bot, `Not digging down further: you did not fall (you stand at ${bot.entity.position.y.toFixed(2)}, not ${landY}).`);
        }
    }
    if (!standsOnTree(bot)) log(bot, 'Dug down through the leaves: on the ground.');
    return !standsOnTree(bot);
}

/** Sneak to the middle of the bot's cell (within 0.15), at most 1.5 s, so its body rests on that block only. */
async function centreOnCell(bot, run) {
    const p = bot.entity.position;
    const c = p.floored().offset(0.5, 0, 0.5);
    const off = () => Math.hypot(bot.entity.position.x - c.x, bot.entity.position.z - c.z);
    if (off() <= 0.15 || typeof bot.setControlState !== 'function') return;
    try {
        bot.setControlState('sneak', true);
        for (let waited = 0; off() > 0.15 && waited < 1500 && !run.aborted; waited += 50) {
            await bot.lookAt(new Vec3(c.x, bot.entity.position.y + 1.62, c.z), true);
            bot.setControlState('forward', true);
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
}

/**
 * Break one leaves block from the ground (G3 round 4 B): collectBlock's walk dug, towered and
 * stepped onto leaves to reach the nearest ones, often in the canopy. Here the walk stays on the
 * ground (treeSafe), the block must be within reach from there, and nothing is dug but the leaves.
 * Returns true when it was broken.
 */
export async function breakLeafFromGround(bot, block, run = currentRun(bot)) {
    const p = block.position;
    bot.pathfinder.setMovements(treeSafe(bot, guardedMovements(bot))); // soak 17 T
    try {
        await within(bot, bot.pathfinder.goto(new pf.goals.GoalNear(p.x, p.y, p.z, TREE_SAFETY.leafReach)),
            TREE_SAFETY.leafWalkMs, () => stopWalking(bot));
    } catch { /* no path: checked below */ }
    if (run.aborted) return false;
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    if (standsOnTree(bot) || eye.distanceTo(p.offset(0.5, 0.5, 0.5)) > TREE_SAFETY.leafReach + 0.5) {
        log(bot, `Could not reach ${block.name} at ${p.x}, ${p.y}, ${p.z} from the ground; skipping it.`);
        return false;
    }
    await bot.dig(block, true);
    if (run.aborted) return true;
    await pickupNearbyItems(bot);
    return true;
}

/**
 * Bounds for picking up a felled tree's drops (G3 smoke C+D). On this pack a branch break fells
 * the whole tree, which falls in the chop direction and drops its logs where it lands, a few
 * seconds later. The search is around the broken branch, not the bot.
 * G3 round 5 A rerun: "no drops appeared within 6 s" three times, and later 25 logs lay around
 * (picked up by item_collecting): a tall spruce lands up to its height away, and late. So the
 * radius is a tall tree's height, the wait for drops 15 s, and the whole pickup at most 60 s;
 * pickupMs lets the last pickup reach the inventory before the gain is counted.
 */
export const FELL_LIMITS = { radius: 20, settleMs: 15_000, quietMs: 2000, walkMs: 8000, totalMs: 60_000, pickupMs: 1000 };

/**
 * After a branch break: wait (bounded) for the drops to appear and settle, then walk to each
 * item within `radius` of the branch, nearest first, each walk and the whole run bounded.
 * The caller counts the real gain from the inventory. Returns the number of walks that arrived.
 */
/**
 * How long the falling tree may take to appear after the cut, and to be gone. G3 round 10 A: a
 * tree still fell more than 15 s after the cut (a giant taiga spruce), so the wait is 30 s.
 */
export const TREE_FALL = { appearMs: 3000, maxMs: 30_000, stepAwayMs: 4000 };

/**
 * collectBlock's time limit for one fell (#356 review 1): the walk and the cut get a block's
 * limit, as any block; the step back, the fall wait and the drop pickup come after the cut (about
 * 95 s), so they are added. Past it the fell is cancelled and ends (fellTree's `cancelled`).
 */
export function fellBlockMs() {
    return COLLECT_LIMITS.blockMs + TREE_FALL.stepAwayMs + TREE_FALL.maxMs + FELL_LIMITS.totalMs + FELL_LIMITS.pickupMs;
}

/**
 * Fell a Dynamic Trees tree safely (G3 round 3 B: the bot was crushed by a falling tree it cut):
 * find its lowest trunk block, stand beside it on the side away from the canopy, never under it
 * or between trunks (felling.js), cut that block, step back at once, wait until the falling tree
 * entity is gone, then collect the logs around the tree. No safe place: the tree is not cut and
 * its blocks are skipped. Returns {cut, skip}: skip, the positions collectBlock must not try again.
 */
export async function fellTree(bot, block, run = currentRun(bot), refused = null, { cancelled = () => false } = {}) {
    // A stopped run, or collectBlock's limit for this fell passed (#356 review 1: the fell went on
    // with rotnStationary set while the collect walked to its next block).
    const over = () => run.aborted || cancelled();
    const base = treeBase(bot, block.position);
    const at = (p) => `${p.x}, ${p.y}, ${p.z}`;
    // The found block too: a branch beyond the canopy radius would bring the same tree back
    // (G3 round 5 A: one tree refused 4 times in one collect, 6 in the run).
    const treeBlocks = (b) => [block.position, b, ...canopyOf(bot, b).cells.filter(p => isBranch(bot.blockAt(p)))];
    if (!base) {
        // Every branch around it, not just this block (round 5 A rerun: a felled tree's trunk the
        // bot still saw, 4 blocks, "its trunk is not in sight" 4 times in each of 2 collects).
        log(bot, `Not cutting the tree at ${at(block.position)}: its trunk is not in sight.`);
        return { cut: false, skip: [block.position, ...branchesNear(bot, block.position)] };
    }
    // A tree already refused in this collect: skipped without a word (refused: base keys).
    if (refused?.has(at(base))) return { cut: false, skip: treeBlocks(base) };
    const spots = standSpots(bot, base);
    if (spots.length === 0) {
        refused?.add(at(base));
        log(bot, `Not cutting the tree at ${at(base)}: no place beside it that is under no branch, off the side its canopy leans to and not between trunks. A falling tree can crush you.`);
        return { cut: false, skip: treeBlocks(base) };
    }
    // Walks near the tree never dig (#242 review 2): a broken branch would fell it onto the bot.
    // And never drop over 3 blocks (G3 round 4 B).
    const walk = async (goal, ms) => {
        const moves = guardedMovements(bot); // soak 17 T
        moves.canDig = false;
        bot.pathfinder.setMovements(moves);
        try { await within(bot, bot.pathfinder.goto(goal), ms, () => stopWalking(bot)); } catch { /* checked by the caller */ }
    };
    let spot = null;
    for (const [i, s] of spots.slice(0, 3).entries()) { // the best few; the walk may not get there
        // The first approach may come from far off or round obstacles: the normal walk limit. Once
        // the bot is at the tree, another place nearby gets a step's time (#242 follow-up).
        await walk(new pf.goals.GoalBlock(s.x, s.y, s.z), i === 0 ? GO_TO_LIMITS.totalMs : GO_TO_LIMITS.stepMs);
        if (over()) return { cut: false, skip: [] };
        if (bot.entity.position.floored().equals(s)) { spot = s; break; }
    }
    if (!spot) {
        refused?.add(at(base));
        log(bot, `Not cutting the tree at ${at(base)}: could not reach a safe place beside it.`);
        return { cut: false, skip: treeBlocks(base) };
    }
    const trunk = bot.blockAt(base);
    if (!isBranch(trunk)) return { cut: false, skip: [base] };
    // The items already near the tree, so its own logs count as new when they land with the fall.
    const itemsBefore = Object.values(bot.entities ?? {}).filter(e => e?.name === 'item' && e.position && e.position.distanceTo(base) <= FELL_LIMITS.radius).length;
    // Hit the side face towards the bot (#242 review 5): the tree falls away from it.
    const face = sideFace(base, spot);
    // Round 5 must show the relaxed guard is safe (#268 review 1): say when the bot cut from under
    // the tree's leaves, in the log and in what the death report reads.
    // Any leaves, vanilla too (#270 review 3: isTreeLeaves matches Dynamic Trees leaves only).
    let underLeaves = false;
    for (let y = spot.y + 2; y <= base.y + FELL_PLAN.canopyHeight && !underLeaves; y++) {
        const b = bot.blockAt(new Vec3(spot.x, y, spot.z));
        underLeaves = isTreeLeaves(b) || isLeafBlock(b);
    }
    await bot.lookAt(base.offset(0.5 + face.x * 0.5, 0.5, 0.5 + face.z * 0.5));
    // Its blocks as the bot sees them now: after the fall they are skipped for this collect, so a
    // trunk the bot still sees is never cut again (round 5 A rerun: one tree cut 4 times).
    const standing = treeBlocks(base);
    // From the cut until the fall and the drops have settled the bot stands still on purpose: the
    // unstuck reflex must not walk it off (G3 round 10 A: it walked the bot into the fall).
    const wasStationary = bot.rotnStationary;
    const release = () => { bot.rotnStationary = wasStationary ?? false; };
    bot.rotnStationary = true;
    try {
        await bot.dig(trunk, true, face);
        bot.rotnLastFell = { at: Date.now(), pos: base.clone ? base.clone() : base, underLeaves }; // the death report reads it
        log(bot, `Cut the tree at ${at(base)} from ${at(spot)}, away from its canopy${underLeaves ? ' (from under its leaves)' : ''}; stepping back.`);
        // Step back at once: the tree falls a moment after the cut.
        const away = retreatFrom(base, spot);
        await walk(new pf.goals.GoalNear(away.x, away.y, away.z, 1), TREE_FALL.stepAwayMs); // a failed step back: still wait
        // Collect only after the falling tree is gone (or never showed up in time).
        const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const falling = () => Object.values(bot.entities ?? {}).some(e => e?.name === FALLING_TREE && e.position && e.position.distanceTo(base) <= 32);
        const start = Date.now();
        let seen = false;
        while (Date.now() - start < TREE_FALL.maxMs && !bot.interrupt_code && !over()) {
            if (falling()) seen = true;
            else if (seen || Date.now() - start >= TREE_FALL.appearMs) break;
            await sleep(200);
        }
        if (over()) return { cut: true, skip: standing };
        await collectFelledDrops(bot, base, {}, itemsBefore, { onSettled: release, stop: over });
        return { cut: true, skip: standing };
    } finally {
        release();
    }
}

async function collectFelledDrops(bot, center, limits = {}, baseline = null, { onSettled = null, stop = () => false } = {}) {
    const L = { ...FELL_LIMITS, ...limits };
    const start = Date.now();
    const left = () => L.totalMs - (Date.now() - start);
    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
    const dropsNear = () => Object.values(bot.entities ?? {})
        .filter(e => e && e.name === 'item' && e.position && e.position.distanceTo(center) <= L.radius);
    // Wait for the fall: until new drops have appeared (more than were already on the ground,
    // #222 review) and stayed the same for quietMs, at most settleMs.
    // baseline: the drops near the tree before the cut (fellTree), as the logs land when the fall ends.
    const before = baseline ?? dropsNear().length;
    let seen = before;
    let changedAt = Date.now();
    while (Date.now() - start < L.settleMs && !bot.interrupt_code && !stop()) {
        await sleep(200);
        const n = dropsNear().length;
        if (n !== seen) { seen = n; changedAt = Date.now(); }
        else if (n > before && Date.now() - changedAt >= L.quietMs) break;
    }
    const where = `${Math.round(center.x)}, ${Math.round(center.y)}, ${Math.round(center.z)}`;
    if (seen <= before) {
        log(bot, `Broke the tree at ${where}: no drops appeared within ${secsText(L.settleMs)}.`);
        if (before === 0) return 0;
    }
    const tried = new Set();
    let walked = 0;
    while (!bot.interrupt_code && left() > 0 && !stop()) {
        // No walk while a tree is still falling near the drops (G3 round 10 A): wait it out, bounded.
        if (Object.values(bot.entities ?? {}).some(e => e?.name === FALLING_TREE && e.position && e.position.distanceTo(center) <= L.radius + 12)) {
            await sleep(Math.min(200, left()));
            continue;
        }
        const here = bot.entity.position;
        // Only drops on firm ground: one caught in another tree's leaves would lead the bot up (G3 round 4 B).
        const item = dropsNear().filter(e => !tried.has(e.id ?? e) && itemOnGround(bot, e))
            .sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))[0];
        if (!item) break;
        tried.add(item.id ?? item);
        const p = item.position;
        onSettled?.(); // the walks to the drops start: the bot no longer stands still on purpose
        try {
            const walk = await within(bot, goToGoal(bot, new pf.goals.GoalNear(p.x, p.y, p.z, 1)),
                Math.min(L.walkMs, left()), () => stopWalking(bot));
            if (walk !== TIMED_OUT) walked++;
        } catch { /* a walk that failed: try the next drop */ }
        await sleep(Math.min(250, left()));
    }
    // The last pickup reaches the inventory a moment after the walk: count after it (round 5 A rerun).
    if (walked > 0) await sleep(Math.min(L.pickupMs ?? 0, Math.max(0, left())));
    const leftBehind = dropsNear().length;
    log(bot, `Felled the tree at ${where}: ${seen} drops within ${L.radius} blocks (${Math.max(0, seen - before)} new), ${leftBehind} left behind`
        + `${leftBehind && left() <= 0 ? ` (the ${secsText(L.totalMs)} limit)` : ''}.`);
    return walked;
}

/**
 * #595 (net-forge): with the Forge dig-time rule, bot.dig throws "dig time for X is Infinity" at once when
 * Tool Progression keeps the held tool from block X (no packet goes out). The block's name, or null.
 */
export function toolProgressionBlock(err) {
    const m = /dig time for (.+) is Infinity/.exec(String(err?.message ?? err ?? ''));
    return m ? m[1] : null;
}
/**
 * The LLM-facing text for it (#595 review 2). #597 review 2: the Forge rule also gives Infinity for a block
 * of hardness below 0 (bedrock, a barrier): no tool breaks it, and it is said so.
 */
export const unbreakableBlock = (block) => (Number.isFinite(block?.hardness) && block.hardness < 0) || block?.diggable === false;
export const betterToolText = (name, block = null) => (unbreakableBlock(block)
    ? `${name} cannot be broken (no tool breaks it); leave it and pick another block.`
    : `${name} needs a better tool (Tool Progression): the tool you have cannot break it; get a higher-tier one first.`);

export async function breakBlockAt(bot, x, y, z) {
    /**
     * Break the block at the given position. Will use the bot's equipped item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate of the block to break.
     * @param {number} y, the y coordinate of the block to break.
     * @param {number} z, the z coordinate of the block to break.
     * @returns {Promise<boolean>} true if the block was broken, false otherwise.
     * @example
     * let position = world.getPosition(bot);
     * await skills.breakBlockAt(bot, position.x, position.y - 1, position.x);
     **/
    if (x == null || y == null || z == null) throw new Error('Invalid position to break block at.');
    let block = bot.blockAt(Vec3(x, y, z));
    if (block.name !== 'air' && !names112.isLiquid(block.name)) {
        if (bot.modes.isOn('cheat')) {
            if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
            let msg = '/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z) + ' air';
            bot.chat(msg);
            log(bot, `Used /setblock to break block at ${x}, ${y}, ${z}.`);
            return true;
        }

        if (bot.entity.position.distanceTo(block.position) > 4.5) {
            let pos = block.position;
            let movements = guardedMovements(bot); // soak 17 T
            movements.canPlaceOn = false;
            movements.allow1by1towers = false;
            bot.pathfinder.setMovements(movements);
            await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
        }
        if (bot.game.gameMode !== 'creative') {
            await bot.tool.equipForBlock(block);
            const itemId = bot.heldItem ? bot.heldItem.type : null
            // Soak 20 (S20c-2, #708 round 3 review 1 (b)): equipForBlock (mineflayer-tool) reads items() (slots 9-44) only, so
            // a pickaxe kept in the off hand (the night's jobs, hands.KEEP_OFF_HAND) was never chosen and cobble or stone
            // stayed. When the held item cannot dig the block, the off-hand pickaxe is taken into the hand for this dig, and
            // whatever took it (here, or the bot.dig wrapper) it goes back into the off hand right after the dig
            // (withOffHandPickaxe: a death later in the job keeps it). #711 review 1, 2: decided by the pack's dig rule
            // (bot.digTime, as the bot.dig wrapper and pit.js), not vanilla canHarvest alone: forge-bridge leaves
            // harvestTools unset for modded blocks (Underground Biomes rock: canHarvest says yes by hand), and a modded
            // pickaxe is no vanilla harvest tool for cobble.
            const off = inv.offHand(bot);
            if (off && isPickaxeItem(off)) {
                return await withOffHandPickaxe(bot, async () => {
                    // #711 round 2 nit 3: the dig rule alone (vanilla canHarvest only when bot.digTime is missing): a modded
                    // pickaxe equipForBlock already chose is not swapped for nothing.
                    if (!heldDigs(bot, block)) {
                        if (!await offHandPickInHand(bot, off) || !heldDigs(bot, block)) {
                            log(bot, `Don't have right tools to break ${block.name}.`);
                            return false;
                        }
                        console.log(`[hands] the ${off.name} from the off hand to break ${block.name}`);
                    }
                    return await digBlockAt(bot, block, x, y, z);
                });
            }
            if (!block.canHarvest(itemId)) {
                log(bot, `Don't have right tools to break ${block.name}.`);
                return false;
            }
        }
        return await digBlockAt(bot, block, x, y, z);
    }
    else {
        log(bot, `Skipping block at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)} because it is ${block.name}.`);
        return false;
    }
}
/**
 * S20c-2: the off-hand pickaxe into the main hand; whether it is held. #711 review 4: straight, never through an inventory
 * slot first (no click leaves it outside both hands). #711 round 2 review 1: swapped with the held slot itself
 * (moveSlotItem 45 <-> 36 + quickBarSlot): the held stack goes into the off hand, so withOffHandPickaxe (that stack against
 * the main hand's before) swaps them back after the dig; bot.equip(off, 'hand') put the pickaxe into an empty or its
 * rotating hotbar slot instead (the held slot moved, or with a full hotbar another stack went to the off hand: no put-back).
 */
async function offHandPickInHand(bot, off) {
    const q = bot.quickBarSlot;
    try {
        if (typeof bot.moveSlotItem === 'function' && Number.isInteger(q) && q >= 0 && q <= 8) await bot.moveSlotItem(inv.OFF_HAND, 36 + q);
        else await bot.equip(off, 'hand');
    } catch { /* checked below */ }
    return bot.heldItem?.name === off.name;
}
/**
 * Whether the held item can dig the block by the pack's dig rule (bot.digTime finite, as hands.js); with no bot.digTime,
 * vanilla canHarvest (#711 round 2 nit 3); unknown: yes.
 */
function heldDigs(bot, block) {
    if (typeof bot.digTime !== 'function') {
        try { return typeof block?.canHarvest !== 'function' || block.canHarvest(bot.heldItem ? bot.heldItem.type : null); } catch { return true; }
    }
    try { return Number.isFinite(bot.digTime(block)); } catch { return true; }
}
/** breakBlockAt's dig with the held item: the Tool Progression refusal said, false; true when dug. */
async function digBlockAt(bot, block, x, y, z) {
    try { await bot.dig(block, true); }
    catch (err) {
        const name = toolProgressionBlock(err);
        if (!name) throw err;
        log(bot, `Cannot break the block at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}: ${betterToolText(name, block)}`);
        return false;
    }
    log(bot, `Broke ${block.name} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    return true;
}


export async function placeBlock(bot, blockType, x, y, z, placeOn='bottom', dontCheat=false) {
    /**
     * Place the given block type at the given position. It will build off from any adjacent blocks. Will fail if there is a block in the way or nothing to build off of.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to place, which can be a block or item name.
     * @param {number} x, the x coordinate of the block to place.
     * @param {number} y, the y coordinate of the block to place.
     * @param {number} z, the z coordinate of the block to place.
     * @param {string} placeOn, the preferred side of the block to place on. Can be 'top', 'bottom', 'north', 'south', 'east', 'west', or 'side'. Defaults to bottom. Will place on first available side if not possible.
     * @param {boolean} dontCheat, overrides cheat mode to place the block normally. Defaults to false.
     * @returns {Promise<boolean>} true if the block was placed, false otherwise.
     * @example
     * let p = world.getPosition(bot);
     * await skills.placeBlock(bot, "oak_log", p.x + 2, p.y, p.x);
     * await skills.placeBlock(bot, "torch", p.x + 1, p.y, p.x, 'side');
     **/
    const target_dest = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));

    if (blockType === 'air') {
        log(bot, `Placing air (removing block) at ${target_dest}.`);
        return await breakBlockAt(bot, x, y, z);
    }

    if (bot.modes.isOn('cheat') && !dontCheat) {
        if (bot.restrict_to_inventory) {
            let block = findItem(bot, blockType);
            if (!block) {
                log(bot, `Cannot place ${blockType}, you are restricted to your current inventory.`);
                return false;
            }
        }

        // invert the facing direction
        let face = placeOn === 'north' ? 'south' : placeOn === 'south' ? 'north' : placeOn === 'east' ? 'west' : 'east';
        if (blockType.includes('torch') && placeOn !== 'bottom') {
            // 1.12 has no wall_torch block (B1b); this cheat-only branch cannot run on RotN (A2)
            if (placeOn !== 'side' && placeOn !== 'top') {
                blockType += `[facing=${face}]`;
            }
        }
        if (blockType.includes('button') || blockType === 'lever') {
            if (placeOn === 'top') {
                blockType += `[face=ceiling]`;
            }
            else if (placeOn === 'bottom') {
                blockType += `[face=floor]`;
            }
            else {
                blockType += `[facing=${face}]`;
            }
        }
        if (blockType === 'ladder' || blockType === 'repeater' || blockType === 'comparator') {
            blockType += `[facing=${face}]`;
        }
        if (blockType.includes('stairs')) {
            blockType += `[facing=${face}]`;
        }
        if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
        let msg = '/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z) + ' ' + blockType;
        bot.chat(msg);
        if (blockType.includes('door'))
            if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
            bot.chat('/setblock ' + Math.floor(x) + ' ' + Math.floor(y+1) + ' ' + Math.floor(z) + ' ' + blockType + '[half=upper]');
        if (blockType.includes('bed'))
            if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
            bot.chat('/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z-1) + ' ' + blockType + '[part=head]');
        log(bot, `Used /setblock to place ${blockType} at ${target_dest}.`);
        return true;
    }

    let item_name = blockType;
    if (item_name == "redstone_wire")
        item_name = "redstone";
    else if (item_name === 'water') {
        item_name = 'water_bucket';
    }
    else if (item_name === 'lava') {
        item_name = 'lava_bucket';
    }
    let block_item = findItem(bot, item_name); // "planks:0" or "planks" (#131 review)
    if (!block_item && bot.game.gameMode === 'creative' && !bot.restrict_to_inventory) {
        await bot.creative.setInventorySlot(36, mc.makeItem(item_name, 1)); // 36 is first hotbar slot
        block_item = findItem(bot, item_name);
    }
    if (!block_item) return fail(bot, 'not-held', `Don't have any ${item_name} to place.`, target_dest, 'placeBlock');

    const targetBlock = bot.blockAt(target_dest);
    if (blockMatcher([blockType])(targetBlock) || (targetBlock.name === names112.GRASS_BLOCK && parseName(blockType)?.name === 'dirt')) {
        return fail(bot, 'already-there', `${blockType} already at ${targetBlock.position}.`, target_dest, 'placeBlock');
    }
    const empty_blocks = names112.EMPTY_BLOCKS; // 1.12 names (B1); "grass" is the solid grass block in 1.12
    if (!empty_blocks.includes(targetBlock.name)) {
        log(bot, `${targetBlock.name} in the way at ${targetBlock.position}.`);
        const removed = await breakBlockAt(bot, x, y, z);
        if (!removed) return fail(bot, 'in-the-way', `Cannot place ${blockType} at ${targetBlock.position}: block in the way.`, target_dest, 'placeBlock');
        await new Promise(resolve => setTimeout(resolve, 200)); // wait for block to break
    }
    // get the buildoffblock and facevec based on whichever adjacent block is not empty
    let buildOffBlock = null;
    let faceVec = null;
    const dir_map = {
        'top': Vec3(0, 1, 0),
        'bottom': Vec3(0, -1, 0),
        'north': Vec3(0, 0, -1),
        'south': Vec3(0, 0, 1),
        'east': Vec3(1, 0, 0),
        'west': Vec3(-1, 0, 0),
    }
    let dirs = [];
    if (placeOn === 'side') {
        dirs.push(dir_map['north'], dir_map['south'], dir_map['east'], dir_map['west']);
    }
    else if (dir_map[placeOn] !== undefined) {
        dirs.push(dir_map[placeOn]);
    }
    else {
        dirs.push(dir_map['bottom']);
        log(bot, `Unknown placeOn value "${placeOn}". Defaulting to bottom.`);
    }
    dirs.push(...Object.values(dir_map).filter(d => !dirs.includes(d)));

    for (let d of dirs) {
        const block = bot.blockAt(target_dest.plus(d));
        if (!empty_blocks.includes(block.name)) {
            buildOffBlock = block;
            faceVec = new Vec3(-d.x, -d.y, -d.z); // invert
            break;
        }
    }
    if (!buildOffBlock) return fail(bot, 'no-face', `Cannot place ${blockType} at ${targetBlock.position}: nothing to place on.`, target_dest, 'placeBlock');

    const pos = bot.entity.position;
    const pos_above = pos.plus(Vec3(0,1,0));
    const dont_move_for = ['torch', 'redstone_torch', 'redstone', 'lever', 'button', 'rail', 'detector_rail', 
        'powered_rail', 'activator_rail', 'tripwire_hook', 'tripwire', 'water_bucket', 'string'];
    if (!dont_move_for.includes(item_name) && (pos.distanceTo(targetBlock.position) < 1.1 || pos_above.distanceTo(targetBlock.position) < 1.1)) {
        // too close
        let goal = new pf.goals.GoalNear(targetBlock.position.x, targetBlock.position.y, targetBlock.position.z, 2);
        let inverted_goal = new pf.goals.GoalInvert(goal);
        bot.pathfinder.setMovements(guardedMovements(bot)); // soak 17 T
        await boundedGoto(bot, inverted_goal, GO_TO_LIMITS.stepMs);
    }
    if (bot.entity.position.distanceTo(targetBlock.position) > 4.5) {
        // too far
        let pos = targetBlock.position;
        bot.pathfinder.setMovements(guardedMovements(bot)); // soak 17 T (goToGoal sets its own)
        await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
    }

    // will throw error if an entity is in the way, and sometimes even if the block was placed
    try {
        if (item_name.includes('bucket')) {
            await useToolOnBlock(bot, item_name, buildOffBlock);
        }
        else {
            await bot.equip(block_item, 'hand');
            await bot.lookAt(buildOffBlock.position.offset(0.5, 0.5, 0.5));
            await bot.placeBlock(buildOffBlock, faceVec);
            log(bot, `Placed ${blockType} at ${target_dest}.`);
            await new Promise(resolve => setTimeout(resolve, 200));
            return true;
        }
    } catch (err) {
        // Round 17 K (dl17:823, 901; dl16:456): the error is kept, and a mob or player standing in the cell is added
        // (K1 review 4: never the bot itself: a torch goes in its own cell fine).
        const inCell = entityInCell(bot, target_dest);
        const why = [safeError(err), inCell ? `${inCell} is in that cell` : null].filter(Boolean).join('; ');
        return fail(bot, 'place-error', `Failed to place ${blockType} at ${target_dest}${why ? `: ${why}` : ''}.`, target_dest, 'placeBlock');
    }
}

/** Round 17 K: the name of a mob or another player whose body is in the cell (it may block a block placed there), or null; never the bot. */
export function entityInCell(bot, cell) {
    const c = { x: Math.floor(cell.x), y: Math.floor(cell.y), z: Math.floor(cell.z) };
    for (const e of Object.values(bot.entities ?? {})) {
        if (!e?.position || e === bot.entity || e.type === 'object' || e.type === 'orb') continue;
        const w = (e.width ?? 0.6) / 2, h = e.height ?? 1.8;
        const p = e.position;
        if (p.x + w > c.x && p.x - w < c.x + 1 && p.z + w > c.z && p.z - w < c.z + 1 && p.y + h > c.y && p.y < c.y + 1)
            return `${e.name ?? e.username ?? 'an entity'}`;
    }
    return null;
}

/** Round 17 K: placeBlock's result, {ok, code, why, where}; placeBlock stays boolean for its callers. */
export function placeBlockResult(bot, ...args) {
    return resultOf(bot, () => placeBlock(bot, ...args), ['placeBlock']);
}

export async function equip(bot, itemName) {
    /**
     * Equip the given item to the proper body part, like tools or armor.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to equip.
     * @returns {Promise<boolean>} true if the item was equipped, false otherwise.
     * @example
     * await skills.equip(bot, "iron_pickaxe");
     **/
    if (itemName === 'hand') {
        await bot.unequip('hand');
        log(bot, `Unequipped hand.`);
        return true;
    }
    // Round 17 V: what the bot carries, or wears already (never the 2x2 grid or the crafting result).
    let item = inv.findIn([...inv.carried(bot), ...inv.wornArmor(bot)], slot => itemMatches(slot, itemName));
    if (!item) {
        if (bot.game.gameMode === "creative") {
            await bot.creative.setInventorySlot(36, mc.makeItem(itemName, 1));
            item = findItem(bot, itemName);
        }
        else {
            log(bot, `You do not have any ${itemName} to equip.`);
            return false;
        }
    }
    if (itemName.includes('leggings')) {
        await bot.equip(item, 'legs');
    }
    else if (itemName.includes('boots')) {
        await bot.equip(item, 'feet');
    }
    else if (itemName.includes('helmet')) {
        await bot.equip(item, 'head');
    }
    else if (itemName.includes('chestplate') || itemName.includes('elytra')) {
        await bot.equip(item, 'torso');
    }
    else if (itemName.includes('shield')) {
        await bot.equip(item, 'off-hand');
    }
    else {
        await bot.equip(item, 'hand');
    }
    log(bot, `Equipped ${itemName}.`);
    return true;
}

export async function discard(bot, itemName, num=-1) {
    /**
     * Discard the given item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to discard.
     * @param {number} num, the number of items to discard. Defaults to -1, which discards all items.
     * @returns {Promise<boolean>} true if the item was discarded, false otherwise.
     * @example
     * await skills.discard(bot, "oak_log");
     **/
    let discarded = 0;
    while (true) {
        let item = findItem(bot, itemName);
        if (!item) {
            break;
        }
        let to_discard = num === -1 ? item.count : Math.min(num - discarded, item.count);
        await bot.toss(item.type, variantMeta(itemName), to_discard);
        discarded += to_discard;
        if (num !== -1 && discarded >= num) {
            break;
        }
    }
    if (discarded === 0) {
        log(bot, `You do not have any ${itemName} to discard.`);
        return false;
    }
    log(bot, `Discarded ${discarded} ${itemName}.`);
    return true;
}

export async function putInChest(bot, itemName, num=-1) {
    /**
     * Put the given item in the nearest chest.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to put in the chest.
     * @param {number} num, the number of items to put in the chest. Defaults to -1, which puts all items.
     * @returns {Promise<boolean>} true if the item was put in the chest, false otherwise.
     * @example
     * await skills.putInChest(bot, "oak_log");
     **/
    let chest = world.getNearestBlock(bot, 'chest', 32);
    if (!chest) {
        log(bot, `Could not find a chest nearby.`);
        return false;
    }
    let item = findItem(bot, itemName);
    if (!item) {
        log(bot, `You do not have any ${itemName} to put in the chest.`);
        return false;
    }
    let to_put = num === -1 ? item.count : Math.min(num, item.count);
    const run = currentRun(bot);
    await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    if (run.aborted) return false;
    // Soak 9: the window part is in-place work, never "stuck" (stationaryWhile).
    return await stationaryWhile(bot, async () => {
        const chestContainer = await bot.openContainer(chest);
        if (run.aborted) { closeQuietly(bot, chestContainer); return false; }
        await chestContainer.deposit(item.type, variantMeta(itemName), to_put);
        await chestContainer.close();
        log(bot, `Successfully put ${to_put} ${itemName} in the chest.`);
        return true;
    });
}

export async function takeFromChest(bot, itemName, num=-1) {
    /**
     * Take the given item from the nearest chest, potentially from multiple slots.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to take from the chest.
     * @param {number} num, the number of items to take from the chest. Defaults to -1, which takes all items.
     * @returns {Promise<boolean>} true if the item was taken from the chest, false otherwise.
     * @example
     * await skills.takeFromChest(bot, "oak_log");
     * **/
    let chest = world.getNearestBlock(bot, 'chest', 32);
    if (!chest) {
        log(bot, `Could not find a chest nearby.`);
        return false;
    }
    const run = currentRun(bot);
    await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    if (run.aborted) return false;
    // Soak 9: the window part is in-place work, never "stuck" (stationaryWhile).
    return await stationaryWhile(bot, async () => {
        const chestContainer = await bot.openContainer(chest);
        if (run.aborted) { closeQuietly(bot, chestContainer); return false; }
    
        // Find all matching items in the chest
        let matchingItems = chestContainer.containerItems().filter(item => itemMatches(item, itemName));
        if (matchingItems.length === 0) {
            log(bot, `Could not find any ${itemName} in the chest.`);
            await chestContainer.close();
            return false;
        }
    
        let totalAvailable = matchingItems.reduce((sum, item) => sum + item.count, 0);
        let remaining = num === -1 ? totalAvailable : Math.min(num, totalAvailable);
        let totalTaken = 0;
    
        // Take items from each slot until we've taken enough or run out
        for (const item of matchingItems) {
            if (remaining <= 0 || run.aborted) break;
        
            let toTakeFromSlot = Math.min(remaining, item.count);
            await chestContainer.withdraw(item.type, variantMeta(itemName), toTakeFromSlot);
        
            totalTaken += toTakeFromSlot;
            remaining -= toTakeFromSlot;
        }
    
        await chestContainer.close();
        log(bot, `Successfully took ${totalTaken} ${itemName} from the chest.`);
        return totalTaken > 0;
    });
}

export async function viewChest(bot) {
    /**
     * View the contents of the nearest chest.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the chest was viewed, false otherwise.
     * @example
     * await skills.viewChest(bot);
     * **/
    let chest = world.getNearestBlock(bot, 'chest', 32);
    if (!chest) {
        log(bot, `Could not find a chest nearby.`);
        return false;
    }
    const run = currentRun(bot);
    await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    if (run.aborted) return false;
    // Soak 9: the window part is in-place work, never "stuck" (stationaryWhile).
    return await stationaryWhile(bot, async () => {
        const chestContainer = await bot.openContainer(chest);
        if (run.aborted) { closeQuietly(bot, chestContainer); return false; }
        let items = chestContainer.containerItems();
        if (items.length === 0) {
            log(bot, `The chest is empty.`);
        }
        else {
            log(bot, `The chest contains:`);
            for (let item of items) {
                log(bot, `${item.count} ${item.name}`);
            }
        }
        await chestContainer.close();
        return true;
    });
}

/**
 * Soak 10 (R6, the lead): the Scroll of New Life (lifescroll:spawnscroll) sets the respawn point where
 * the bot stands and never teleports (rotn-data). Only the night routine uses it, once, by skill
 * (bot.rotnScrollBySkill); the model is refused, with why. Returns whether it was refused.
 */
export function spawnScrollRefused(bot, item) {
    if (bot?.rotnScrollBySkill === true) return false;
    // #581 review 2: by the parsed name (any case, a trailing meta, spaces), and by the slot the name
    // would equip ("lifescroll:spawnscroll:0", "LIFESCROLL:SPAWNSCROLL" got through).
    const isScroll = (n) => /(^|:)spawnscroll$/.test(String(n ?? '').trim().toLowerCase().replace(/:\d+$/, ''));
    const name = typeof item === 'string' ? item : item?.name;
    let slot = null;
    if (typeof item === 'string') { try { slot = inv.findIn(inv.everyStack(bot), s => itemMatches(s, item.trim())); } catch { slot = null; } }
    if (!isScroll(name) && !isScroll(slot?.name)) return false;
    log(bot, 'Not using the Scroll of New Life (lifescroll:spawnscroll): it sets your respawn point where you stand and does not teleport. '
        + 'The night routine uses it once, at a closed shelter far from the spawn and every place you died; never use it yourself.');
    return true;
}

export async function consume(bot, itemName="") {
    /**
     * Eat/drink the given item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item to eat/drink.
     * @returns {Promise<boolean>} true if the item was eaten, false otherwise.
     * @example
     * await skills.eat(bot, "apple");
     **/
    let item, name, where = '';
    if (itemName) {
        item = findItem(bot, itemName);
        name = itemName;
    }
    // Soak 16 (22:01:16): "You do not have any animania:raw_prime_pork to eat" with 3 held: not in slots 9-44 (the
    // hen's pecks had cut a craft short). The off hand, then the 2x2 grid and the cursor (put back first).
    if (!item && itemName) {
        const off = inv.offHand(bot);
        if (off && itemMatches(off, itemName)) { item = off; where = ' (from the off hand)'; }
    }
    if (!item && itemName) {
        const v = inv.view(bot); // round 17 V
        const inGrid = v.grid.some(st => itemMatches(st, itemName));
        const onCursor = !!v.cursor && itemMatches(v.cursor, itemName);
        if (inGrid || onCursor) {
            try { if (onCursor) await clearCursor(bot); if (inGrid) await returnGrid(bot, 'consume'); } catch { /* looked for again below */ }
            item = findItem(bot, itemName);
            if (item) where = ` (it was ${onCursor ? 'on the cursor' : 'in the 2x2 crafting grid'}; put back first)`;
        }
    }
    if (!item) {
        log(bot, `You do not have any ${name} to eat.`);
        return false;
    }
    if (where) log(bot, `Eating ${name}${where}.`);
    if (spawnScrollRefused(bot, item)) return false;
    // Soak 14 (F1): !consume("wheat") at food 2 ended in "Promise timed out" 3 s later. An item that is no food
    // on this pack (rotn-data's food values) and no drink is said at once.
    // #612 review 8 (the lead): an item rotn-data knows as no food (its class no food, drink or potion: wheat, a
    // water bucket) is refused; one rotn-data does not list, or a food it has no value for, gets a short try.
    const known = (() => { try { return rotnItem(rotnRegistryName(item.name)); } catch { return null; } })();
    const value = foodValue(item);
    if (!value && known && !EDIBLE_CLASS.test(known.class ?? '')) {
        log(bot, `${item.name} is not food on this pack: nothing to eat.${/(^|:)wheat$/.test(item.name ?? '') ? ' 3 wheat make bread at a crafting table.' : ''}`);
        return false;
    }
    await bot.equip(item, 'hand');
    const before = bot.food;
    if (!value) {
        let timer;
        const r = await Promise.race([Promise.resolve(bot.consume()).then(() => 'ok', () => 'failed'),
            new Promise(resolve => { timer = setTimeout(() => resolve('time'), CONSUME_TRY_MS); })]).finally(() => clearTimeout(timer));
        if (r !== 'ok') { log(bot, `${item.name} was not eaten within ${CONSUME_TRY_MS / 1000} s: it may be no food on this pack.`); return false; }
    } else await bot.consume();
    await logAte(bot, foodKey(item), before); // G4 #5: the journal's eat line (the same item form as the eating reflex)
    log(bot, `Consumed ${item.name}.`);
    return true;
}


export async function giveToPlayer(bot, itemType, username, num=1) {
    /**
     * Give one of the specified item to the specified player
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemType, the name of the item to give.
     * @param {string} username, the username of the player to give the item to.
     * @param {number} num, the number of items to give. Defaults to 1.
     * @returns {Promise<boolean>} true if the item was given, false otherwise.
     * @example
     * await skills.giveToPlayer(bot, "oak_log", "player1");
     **/
    if (bot.username === username) {
        log(bot, `You cannot give items to yourself.`);
        return false;
    }
    let player = bot.players[username].entity
    if (!player) {
        log(bot, `Could not find ${username}.`);
        return false;
    }
    await goToPlayer(bot, username, 3);
    // if we are 2 below the player
    log(bot, bot.entity.position.y, player.position.y);
    if (bot.entity.position.y < player.position.y - 1) {
        await goToPlayer(bot, username, 1);
    }
    // if we are too close, make some distance
    if (bot.entity.position.distanceTo(player.position) < 2) {
        let too_close = true;
        let start_moving_away = Date.now();
        await moveAwayFromEntity(bot, player, 2);
        while (too_close && !bot.interrupt_code) {
            await new Promise(resolve => setTimeout(resolve, 500));
            too_close = bot.entity.position.distanceTo(player.position) < 5;
            if (too_close) {
                await moveAwayFromEntity(bot, player, 5);
            }
            if (Date.now() - start_moving_away > 3000) {
                break;
            }
        }
        if (too_close) {
            log(bot, `Failed to give ${itemType} to ${username}, too close.`);
            return false;
        }
    }

    await bot.lookAt(player.position);
    if (await discard(bot, itemType, num)) {
        let given = false;
        bot.once('playerCollect', (collector, collected) => {
            console.log(collected.name);
            if (collector.username === username) {
                log(bot, `${username} received ${itemType}.`);
                given = true;
            }
        });
        let start = Date.now();
        while (!given && !bot.interrupt_code) {
            await new Promise(resolve => setTimeout(resolve, 500));
            if (given) {
                return true;
            }
            if (Date.now() - start > 3000) {
                break;
            }
        }
    }
    log(bot, `Failed to give ${itemType} to ${username}, it was never received.`);
    return false;
}

/**
 * Soak 16 trap (21:17-21:20, the lead's go): a destructive !goToCoordinates tunnelled 57 blocks across and 11 down
 * through stone, used up the stone pickaxe (131 uses) on the way and ended "Unable to reach" in a tunnel it could not
 * leave. The walks' rules now:
 * - floor: no block broken below min(the start's y, the goal's y) - floorBelow (with a pickaxe), or below that min
 *   (without one): a walk never digs deeper than both of its ends;
 * - the pickaxe's last uses (pickaxe.walkKeep: 20% of its uses, #642 review 8) are never spent on a walk (no block
 *   that needs a pickaxe is broken then); the escape may use them;
 * - without such a pickaxe, no destructive fallback: only the non-destructive movements (and no stone at all).
 * pickaxeMs: how long the pickaxe's uses are cached during a search (the cost function runs per block).
 */
// Soak 17 T: the walk rules (WALK_GUARD, walkFloorY, guardWalkBreaks) live in movements.js (the seed of round 17 W).
export { WALK_GUARD, walkFloorY, guardWalkBreaks } from './movements.js';

export async function goToGoal(bot, goal, { canDig = true, offTrees = false, noBuild = false, keep = true } = {}) {
    /**
     * Navigate to the given goal. Use doors and attempt minimally destructive movements.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {pf.goals.Goal} goal, the goal to navigate to.
     * @param {{canDig?: boolean, offTrees?: boolean, noBuild?: boolean}} options, canDig false: never dig (no
     *   destructive fallback). offTrees (soak 5, the unstuck walk): never a step onto a place above
     *   a tree part (leaves, a branch, a trunk shell) and never a tree part broken. noBuild (#557
     *   review 2, the night's walks to better ground): no 1x1 tower and no scaffolding, so the walk
     *   never spends the blocks the shelter needs (as treeSafe).
     **/

    // Every walk is fall-safe (G3 round 4 B, fall_safety.js): no drop over 3 blocks, and never a
    // broken Dynamic Trees branch, which fells the tree (also the stuck reflex's walk away).
    // G4 #5: and steps around poison ivy and thorns (touch-hazard plants, foraging.js plantSafe).
    // Soak 16 trap: the walk's rules (WALK_GUARD): the break floor, the pickaxe's last uses kept, and no destructive
    // fallback without a pickaxe that has them. Soak 17 T: built by movements.guardedMovements (and a collect's floor).
    // #665 round 1 (the lead): keep false (the hazard walks: a falling block, lava or fire, the unstuck walk) may spend
    // the pickaxe's last uses; the floor stays.
    const pickaxeOk = keep ? walkPickaxeOk(bot) : !!bestPickaxe(bot);
    const floorY = walkFloorY(bot, goal, { pickaxe: pickaxeOk });
    const nonDestructiveMovements = plantSafe(guardedMovements(bot, { floorY, keep }));
    const dontBreakBlocks = ['glass', 'glass_pane'];
    for (let block of dontBreakBlocks) {
        nonDestructiveMovements.blocksCantBreak.add(mc.getBlockId(block));
    }
    nonDestructiveMovements.placeCost = 2;
    nonDestructiveMovements.digCost = 10;
    // A caller that set no-dig movements (pickupNearbyItems) used to get these replaced by digging
    // ones here; a drop resting on leaves then led the bot up into the tree (G3 round 4 B).
    if (!canDig) nonDestructiveMovements.canDig = false;

    const destructiveMovements = canDig && pickaxeOk ? plantSafe(guardedMovements(bot, { floorY, keep })) : nonDestructiveMovements;
    if (offTrees) for (const m of new Set([nonDestructiveMovements, destructiveMovements])) offTreeParts(bot, m);
    if (noBuild) for (const m of new Set([nonDestructiveMovements, destructiveMovements])) { m.allow1by1towers = false; m.scafoldingBlocks = []; }

    let final_movements = destructiveMovements;

    const pathfind_timeout = 1000;
    if (await bot.pathfinder.getPathTo(nonDestructiveMovements, goal, pathfind_timeout).status === 'success') {
        final_movements = nonDestructiveMovements;
        log(bot, `Found non-destructive path.`);
    }
    else if (await bot.pathfinder.getPathTo(destructiveMovements, goal, pathfind_timeout).status === 'success') {
        log(bot, `Found destructive path.`);
    }
    // Soak 8 (the flooded pit; the lead's escape plan, PR 1): getPathTo runs one tick of the search
    // (the pathfinder's tickTimeout, 40 ms) whatever its timeout, so any path that takes longer to
    // find failed both checks above. A real search of up to GO_TO_LIMITS.planMs (planPath) first.
    else if ((await planPath(bot, destructiveMovements, goal, GO_TO_LIMITS.planMs))?.status === 'success') {
        log(bot, `Found destructive path (after a longer search).`);
    }
    else {
        log(bot, `Path not found, but attempting to navigate anyway using destructive movements.`);
    }

    const doorCheckInterval = startDoorInterval(bot);

    bot.pathfinder.setMovements(final_movements);
    try {
        // Bounded (G3 smoke C+D: !searchForBlock("log", 64) never returned): pathfinder.goto has
        // no time limit and can keep going on partial paths. At the limit the walk is stopped
        // and this throws, as a stopped walk does; goToPosition reports it.
        const limitMs = GO_TO_LIMITS.totalMs;
        const walked = await within(bot, bot.pathfinder.goto(goal), limitMs, () => stopWalking(bot));
        clearInterval(doorCheckInterval);
        if (walked === TIMED_OUT) {
            // #571 review 3: within() ends on a stop too; that is a stopped walk, not the time limit.
            if (bot.interrupt_code) { log(bot, 'Walk stopped (interrupted).'); return false; }
            throw new Error(`time limit of ${secsText(limitMs)} reached`);
        }
        return true;
    } catch (err) {
        clearInterval(doorCheckInterval);
        // A stopped walk is an interrupt, not an error (G3 round 2: the flee threw "PathStopped"
        // twice and the mode reported "Code threw exception"): something stopped the pathfinder
        // (a new action, a death, a reflex). Returns false; the caller decides what that means.
        if (err?.name === 'PathStopped') {
            log(bot, 'Walk stopped (interrupted).');
            return false;
        }
        // Soak 16 (E): a walk that failed (no path, the time limit): the post-condition of a !goTo-type command
        // escapes only after such a walk (actions.js POST_ESCAPE 'failed').
        bot.rotnWalkFailedAt = Date.now();
        // we need to catch so we can clean up the door check interval, then rethrow the error
        throw err;
    }
}

/**
 * Soak 5 (01:42:51): the unstuck walk "Moved away from (6, 85, -116) to (8, 61, -118)", a fall of
 * 24 blocks on a fall-safe path: the bot stood at the edge of a tree, and the leaves it walked on did
 * not hold. These movements never step onto a place above a tree part, nor break one.
 */
const NEVER_COST = 1000;
export function offTreeParts(bot, movements) {
    if (!movements || movements.rotnOffTrees) return movements;
    const below = (b) => (b?.position ? bot.blockAt(b.position.offset(0, -1, 0)) : null);
    movements.exclusionAreasStep.push((b) => (isTreePart(below(b)) ? NEVER_COST : 0));
    movements.exclusionAreasBreak.push((b) => (isTreePart(b) ? NEVER_COST : 0));
    // #499 review 2: a drop down lands where no step exclusion looks: never onto a tree part either;
    // and no parkour jump (its landing is not checked).
    const landing = movements.getLandingBlock.bind(movements);
    movements.getLandingBlock = (node, dir) => {
        const land = landing(node, dir);
        return land && !land.liquid && isTreePart(below(land)) ? null : land;
    };
    movements.allowParkour = false;
    movements.rotnOffTrees = true;
    return movements;
}

let _doorInterval = null;
function startDoorInterval(bot) {
    /**
     * Start helper interval that opens nearby doors if the bot is stuck.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {number} the interval id.
     **/
    if (_doorInterval) {
        clearInterval(_doorInterval);
    }
    let prev_pos = bot.entity.position.clone();
    let prev_check = Date.now();
    let stuck_time = 0;


    const doorCheckInterval = setInterval(() => {
        const now = Date.now();
        if (bot.entity.position.distanceTo(prev_pos) >= 0.1) {
            stuck_time = 0;
        } else {
            stuck_time += now - prev_check;
        }
        
        if (stuck_time > 1200) {
            // shuffle positions so we're not always opening the same door
            const positions = [
                bot.entity.position.clone(),
                bot.entity.position.offset(0, 0, 1),
                bot.entity.position.offset(0, 0, -1), 
                bot.entity.position.offset(1, 0, 0),
                bot.entity.position.offset(-1, 0, 0),
            ]
            let elevated_positions = positions.map(position => position.offset(0, 1, 0));
            positions.push(...elevated_positions);
            positions.push(bot.entity.position.offset(0, 2, 0)); // above head
            positions.push(bot.entity.position.offset(0, -1, 0)); // below feet
            
            let currentIndex = positions.length;
            while (currentIndex != 0) {
                let randomIndex = Math.floor(Math.random() * currentIndex);
                currentIndex--;
                [positions[currentIndex], positions[randomIndex]] = [
                positions[randomIndex], positions[currentIndex]];
            }
            
            for (let position of positions) {
                let block = bot.blockAt(position);
                if (block && block.name &&
                    !block.name.includes('iron') &&
                    (block.name.includes('door') ||
                     block.name.includes('fence_gate') ||
                     block.name.includes('trapdoor'))) 
                {
                    bot.activateBlock(block);
                    break;
                }
            }
            stuck_time = 0;
        }
        prev_pos = bot.entity.position.clone();
        prev_check = now;
    }, 200);
    _doorInterval = doorCheckInterval;
    return doorCheckInterval;
}

export async function goToPosition(bot, x, y, z, min_distance=2) {
    /**
     * Navigate to the given position.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate to navigate to. If null, the bot's current x coordinate will be used.
     * @param {number} y, the y coordinate to navigate to. If null, the bot's current y coordinate will be used.
     * @param {number} z, the z coordinate to navigate to. If null, the bot's current z coordinate will be used.
     * @param {number} distance, the distance to keep from the position. Defaults to 2.
     * @returns {Promise<boolean>} true if the position was reached, false otherwise.
     * @example
     * let position = world.world.getNearestBlock(bot, "oak_log", 64).position;
     * await skills.goToPosition(bot, position.x, position.y, position.x + 20);
     **/
    const run = currentRun(bot); // checked after the walk (#225 review)
    if (x == null || y == null || z == null) {
        log(bot, `Missing coordinates, given x:${x} y:${y} z:${z}`);
        return false;
    }
    if (bot.modes.isOn('cheat')) {
        bot.chat('/tp @s ' + x + ' ' + y + ' ' + z);
        log(bot, `Teleported to ${x}, ${y}, ${z}.`);
        return true;
    }
    
    const checkDigProgress = () => {
        if (bot.targetDigBlock) {
            const targetBlock = bot.targetDigBlock;
            const itemId = bot.heldItem ? bot.heldItem.type : null;
            if (!targetBlock.canHarvest(itemId)) {
                log(bot, `Pathfinding stopped: Cannot break ${targetBlock.name} with current tools.`);
                bot.pathfinder.stop();
                bot.stopDigging();
            }
        }
    };
    
    const progressInterval = setInterval(checkDigProgress, 1000);
    
    try {
        await goToGoal(bot, new pf.goals.GoalNear(x, y, z, min_distance));
        clearInterval(progressInterval);
        if (run.aborted) return false; // its command already reported failure
        const distance = bot.entity.position.distanceTo(new Vec3(x, y, z));
        if (distance <= min_distance+1) {
            log(bot, `You have reached at ${x}, ${y}, ${z}.`);
            // #642 review 7: a goal reached on purpose (its own y) for the walk post-condition (actions.js).
            bot.rotnWalkReached = { at: Date.now(), y: Math.floor(y) };
            return true;
        }
        else {
            log(bot, `Unable to reach ${x}, ${y}, ${z}, you are ${Math.round(distance)} blocks away.`);
            // Soak 16 trap (21:19:50): a walk that ended short is a failed walk too (actions.js POST_ESCAPE): it did not
            // throw, so goToGoal's catch never stamped it and the post-condition never checked for a trap.
            bot.rotnWalkFailedAt = Date.now();
            return false;
        }
    } catch (err) {
        log(bot, `Pathfinding stopped: ${err.message}.`);
        clearInterval(progressInterval);
        return false;
    }
}

/** standOnBlock: one more walk when the first ends within this many blocks (off by one). */
export const STAND_ON_RETRY_WITHIN = 2;

/**
 * Stand on top of the block at x, y, z (the block's own coordinates) and check it (G3 round 5 C,
 * the lead: the bot ended beside the gold block, said it stood on it and called !taskDone). It walks
 * to x, y+1, z with range 0, then checks that the block under its feet is that block (and named
 * blockName, when given). Off by one: one more walk. Returns true only when the check passed.
 * @param {MinecraftBot} bot
 * @param {number} x, y, z the block to stand on.
 * @param {string} blockName the block it must be, or null for any solid block.
 * @returns {Promise<boolean>}
 * @example
 * await skills.standOnBlock(bot, -42, 68, -50, "gold_block");
 */
export async function standOnBlock(bot, x, y, z, blockName = null) {
    const run = currentRun(bot);
    const target = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), name: blockName || null };
    const what = describeTarget(target);
    const block = bot.blockAt(new Vec3(target.x, target.y, target.z));
    if (block && target.name && !sameBlock(block.name, target.name)) {
        log(bot, `The block at ${target.x} ${target.y} ${target.z} is ${block.name}, not ${target.name}; not standing on it.`);
        return false;
    }
    if (block && block.boundingBox !== 'block') {
        log(bot, `There is nothing to stand on at ${target.x} ${target.y} ${target.z}: the block there is ${block.name}.`);
        return false;
    }
    let check = null;
    for (let walk = 1; walk <= 2; walk++) {
        await goToPosition(bot, target.x, target.y + 1, target.z, 0);
        if (run.aborted) return false; // its command already reported failure
        check = standCheck(bot, target);
        if (check.ok) {
            log(bot, `You are standing on ${what} (checked: it is the block under your feet).`);
            return true;
        }
        const p = bot.entity.position;
        const off = Math.hypot(p.x - (target.x + 0.5), p.z - (target.z + 0.5));
        if (walk === 1 && off <= STAND_ON_RETRY_WITHIN) log(bot, `Not on it yet: ${check.why}. Trying once more.`);
        else break;
    }
    log(bot, `You are NOT standing on ${what}: ${check.why}. Do not say you are on it, and do not report a task done for it.`);
    return false;
}

/** A search for wood: a log or a tree's branch (or what a felled tree gives, by rotn-data). */
function isWoodSearch(blockType) {
    const name = parseName(blockType)?.name ?? blockType;
    return isBranch({ name }) || oreMemberNames('logWood').some(n => (parseName(n)?.name ?? n) === name)
        || worldSources(blockType).some(s => s.id === 'fell-tree');
}

export async function goToNearestBlock(bot, blockType,  min_distance=2, range=64) {
    /**
     * Navigate to the nearest block of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to navigate to.
     * @param {number} min_distance, the distance to keep from the block. Defaults to 2.
     * @param {number} range, the range to look for the block. Defaults to 64.
     * @returns {Promise<boolean>} true if the block was reached, false otherwise.
     * @example
     * await skills.goToNearestBlock(bot, "oak_log", 64, 2);
     * **/
    const MAX_RANGE = 512;
    if (range > MAX_RANGE) {
        log(bot, `Maximum search range capped at ${MAX_RANGE}. `);
        range = MAX_RANGE;
    }
    let block = null;
    if (blockType === 'water' || blockType === 'lava') {
        let blocks = world.getNearestBlocksWhere(bot, block => block.name === blockType && block.metadata === 0, range, 1);
        if (blocks.length === 0) {
            log(bot, `Could not find any source ${blockType} in ${range} blocks, looking for uncollectable flowing instead...`);
            blocks = world.getNearestBlocksWhere(bot, block => block.name === blockType, range, 1);
        }
        block = blocks[0];
    }
    else if (isWoodSearch(blockType)) {
        // Wood: a tree on the surface, never a log underground (G3 round 5 A rerun: a log at
        // y 45 under the surface, and the walk ran out its 180 s). On this pack trees are
        // Dynamic Trees branches, so those are searched too (rotn-data fell-tree).
        const names = [blockType, ...worldSources(blockType).filter(s => s.id === 'fell-tree').flatMap(s => s.blocks)];
        block = world.getNearestBlocksWhere(bot, blockMatcher(names), range, 64)
            .find(b => b && !world.isUnderground(bot, b.position)) ?? null;
        if (!block) {
            log(bot, `Could not find any ${blockType} on the surface in ${range} blocks (logs underground are left alone).`);
            return false;
        }
    }
    else {
        block = world.getNearestBlock(bot, blockType, range);
    }
    if (!block) {
        log(bot, `Could not find any ${blockType} in ${range} blocks.`);
        return false;
    }
    log(bot, `Found ${blockType} at ${block.position}. Navigating...`);
    return await goToPosition(bot, block.position.x, block.position.y, block.position.z, min_distance);
}

export async function goToNearestEntity(bot, entityType, min_distance=2, range=64) {
    /**
     * Navigate to the nearest entity of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} entityType, the type of entity to navigate to.
     * @param {number} min_distance, the distance to keep from the entity. Defaults to 2.
     * @param {number} range, the range to look for the entity. Defaults to 64.
     * @returns {Promise<boolean>} true if the entity was reached, false otherwise.
     **/
    let entity = world.getNearestEntityWhere(bot, entity => entity.name === entityType, range);
    if (!entity) {
        log(bot, `Could not find any ${entityType} in ${range} blocks.`);
        return false;
    }
    let distance = bot.entity.position.distanceTo(entity.position);
    log(bot, `Found ${entityType} ${distance} blocks away.`);
    return await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z, min_distance);
}

export async function goToPlayer(bot, username, distance=3) {
    /**
     * Navigate to the given player.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} username, the username of the player to navigate to.
     * @param {number} distance, the goal distance to the player.
     * @returns {Promise<boolean>} true if the player was found, false otherwise.
     * @example
     * await skills.goToPlayer(bot, "player");
     **/
    if (bot.username === username) {
        log(bot, `You are already at ${username}.`);
        return true;
    }
    if (bot.modes.isOn('cheat')) {
        bot.chat('/tp @s ' + username);
        log(bot, `Teleported to ${username}.`);
        return true;
    }

    // G4 #3 prep: an unknown name threw a TypeError (bot.players[username] undefined); the model
    // may also write a giver's name in the wrong case.
    const found = findPlayer(bot, username);
    if (!found?.entity) {
        log(bot, `Could not find ${username}: not online, or too far away to see.`);
        return false;
    }
    bot.modes.pause('self_defense');
    bot.modes.pause('cowardice');

    distance = Math.max(distance, 0.5);
    const goal = new pf.goals.GoalFollow(found.entity, distance);

    // goToGoal is fall-safe and bounded; false when the walk was stopped (G4 #3 prep: it said
    // "You have reached" after a stopped walk too).
    if (!await goToGoal(bot, goal)) {
        log(bot, `Did not reach ${found.username}.`);
        return false;
    }
    log(bot, `You have reached ${found.username}.`);
    return true;
}

/**
 * The online player of that name: the exact name, else the one name that differs only in case
 * (the model may write "jqdaw" for JQDAW). { username, entity } (entity null while out of sight),
 * or null.
 */
export function findPlayer(bot, username) {
    const players = bot?.players ?? {};
    if (typeof username !== 'string' || username === '') return null;
    let p = players[username];
    if (!p) {
        const same = Object.keys(players).filter(n => n.toLowerCase() === username.toLowerCase());
        if (same.length === 1) p = players[same[0]];
    }
    if (!p) return null;
    return { username: p.username ?? username, entity: p.entity ?? null };
}


/** How long a follow waits for a player it cannot see before it stops (#323 review 2). */
export const FOLLOW_LIMITS = { lostMs: 12_000 };

export async function followPlayer(bot, username, distance=4) {
    /**
     * Follow the given player endlessly. Will not return until the code is manually stopped.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} username, the username of the player to follow.
     * @returns {Promise<boolean>} true if the player was found, false otherwise.
     * @example
     * await skills.followPlayer(bot, "player");
     **/
    // G4 #3 prep: an unknown name threw a TypeError; a name in the wrong case is found.
    const found = findPlayer(bot, username);
    if (!found?.entity) {
        log(bot, `Could not find ${username}: not online, or too far away to see.`);
        return false;
    }
    username = found.username;
    let player = found.entity;

    // Fall-safe, like every other walk (G3 round 4 B, fall_safety.js): no drop over 3 blocks and
    // never a broken Dynamic Trees branch, which fells the tree onto the bot.
    // Soak 17 T: guarded with no floor of its own (a player leads the walk; the pickaxe's keep still holds).
    const move = guardedMovements(bot, { floorY: null });
    move.digCost = 10;
    bot.pathfinder.setMovements(move);
    let doorCheckInterval = startDoorInterval(bot);

    bot.pathfinder.setGoal(new pf.goals.GoalFollow(player, distance), true);
    log(bot, `You are now actively following player ${username}.`);


    let lostSince = null; // when the player's entity went (a death, a dimension change, out of sight)
    while (!bot.interrupt_code) {
        await new Promise(resolve => setTimeout(resolve, 500));
        if (bot.interrupt_code) break;
        // No entity: mineflayer clears it on a death, a dimension change or a short loss of
        // tracking, so wait FOLLOW_LIMITS.lostMs for it to come back (#323 review 2); only then stop,
        // rather than follow a stale entity. A new entity (a respawn, back in sight) gets a new goal.
        const seen = findPlayer(bot, username)?.entity;
        if (!seen) {
            if (lostSince === null) {
                lostSince = Date.now();
                log(bot, `Lost sight of ${username}; waiting up to ${secsText(FOLLOW_LIMITS.lostMs)} for them.`);
            }
            if (Date.now() - lostSince < FOLLOW_LIMITS.lostMs) continue;
            log(bot, `Stopped following ${username}: not seen for ${secsText(FOLLOW_LIMITS.lostMs)} (they left, or are too far away to see).`);
            clearInterval(doorCheckInterval);
            bot.pathfinder.stop();
            return false;
        }
        if (lostSince !== null) {
            lostSince = null;
            log(bot, `Following ${username} again.`);
        }
        if (seen !== player) {
            player = seen;
            bot.pathfinder.setGoal(new pf.goals.GoalFollow(player, distance), true);
        }
        // in cheat mode, if the distance is too far, teleport to the player
        const distance_from_player = bot.entity.position.distanceTo(player.position);

        const teleport_distance = 100;
        const ignore_modes_distance = 30; 
        const nearby_distance = distance + 2;

        if (distance_from_player > teleport_distance && bot.modes.isOn('cheat')) {
            // teleport with cheat mode
            await goToPlayer(bot, username);
        }
        else if (distance_from_player > ignore_modes_distance) {
            // these modes slow down the bot, and we want to catch up
            bot.modes.pause('item_collecting');
            bot.modes.pause('hunting');
            bot.modes.pause('torch_placing');
        }
        else if (distance_from_player <= ignore_modes_distance) {
            bot.modes.unpause('item_collecting');
            bot.modes.unpause('hunting');
            bot.modes.unpause('torch_placing');
        }

        if (distance_from_player <= nearby_distance) {
            clearInterval(doorCheckInterval);
            doorCheckInterval = null;
            bot.modes.pause('unstuck');
            bot.modes.pause('elbow_room');
        }
        else {
            if (!doorCheckInterval) {
                doorCheckInterval = startDoorInterval(bot);
            }
            bot.modes.unpause('unstuck');
            bot.modes.unpause('elbow_room');
        }
    }
    clearInterval(doorCheckInterval);
    return true;
}


export async function moveAway(bot, distance, { offTrees = false, keep = true } = {}) {
    /**
     * Move away from current position in any direction.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} distance, the distance to move away.
     * @param {{offTrees?: boolean}} options, offTrees: never step above or break a tree part (goToGoal).
     * @returns {Promise<boolean>} true if the bot moved away, false otherwise.
     * @example
     * await skills.moveAway(bot, 8);
     **/
    // A copy: a server position packet (a respawn) changes bot.entity.position in place, and the
    // log line then named the wrong start (G3 round 4 B: "Moved away from" the respawn point).
    const pos = bot.entity.position.clone();
    let goal = new pf.goals.GoalNear(pos.x, pos.y, pos.z, distance);
    let inverted_goal = new pf.goals.GoalInvert(goal);
    bot.pathfinder.setMovements(guardedMovements(bot)); // goToGoal's are fall-safe too (G3 round 4 B); soak 17 T: and guarded

    if (bot.modes.isOn('cheat')) {
        const move = guardedMovements(bot); // soak 17 T
        const path = await bot.pathfinder.getPathTo(move, inverted_goal, 10000);
        let last_move = path.path[path.path.length-1];
        if (last_move) {
            let x = Math.floor(last_move.x);
            let y = Math.floor(last_move.y);
            let z = Math.floor(last_move.z);
            bot.chat('/tp @s ' + x + ' ' + y + ' ' + z);
            return true;
        }
    }

    if (!await goToGoal(bot, inverted_goal, { offTrees, keep })) return false; // stopped: an interrupt (round 2)
    let new_pos = bot.entity.position;
    log(bot, `Moved away from ${pos.floored()} to ${new_pos.floored()}.`);
    return true;
}

export async function moveAwayFromEntity(bot, entity, distance=16) {
    /**
     * Move away from the given entity.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Entity} entity, the entity to move away from.
     * @param {number} distance, the distance to move away.
     * @returns {Promise<boolean>} true if the bot moved away, false otherwise.
     **/
    let goal = new pf.goals.GoalFollow(entity, distance);
    let inverted_goal = new pf.goals.GoalInvert(goal);
    bot.pathfinder.setMovements(guardedMovements(bot)); // soak 17 T
    // An entity that follows keeps an inverted goal from ever ending: bounded (G3 review of #221).
    return await boundedGoto(bot, inverted_goal, GO_TO_LIMITS.fleeMs) === true;
}

/** The enemies within `distance` as one point, each weighted 1/d^2 (avoidEnemies), or null when there is none. */
export function enemiesPoint(bot, isEnemy, distance) {
    const here = bot.entity.position;
    let w = 0, x = 0, y = 0, z = 0;
    for (const e of Object.values(bot.entities ?? {})) {
        if (!e?.position || e === bot.entity || !isEnemy(e)) continue;
        const d = here.distanceTo(e.position);
        if (d >= distance) continue;
        const k = 1 / Math.max(d * d, 0.25);
        w += k; x += k * e.position.x; y += k * e.position.y; z += k * e.position.z;
    }
    return w > 0 ? Vec3(x / w, y / w, z / w) : null;
}

/** #497 review 3: the flee counts as blocked (the bot is cornered) after this many 500 ms ticks in a row not moving. */
export const AVOID = { blockedTicks: 2 };

export async function avoidEnemies(bot, distance=16, isEnemy=(entity) => mc.isHostile(entity), canHit=() => true) {
    /**
     * Move a given distance away from all nearby enemy mobs.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} distance, the distance to move away.
     * @param {function} isEnemy, which mobs to move away from (skills-rotn D2c). Defaults to mc.isHostile.
     * @param {function} canHit, whether a cornered bot may hit that mob (never a creeper or a dragon).
     *   Soak 5 (#497 review 3): cornered means the flee is blocked: the pathfinder has not moved for
     *   AVOID.blockedTicks ticks in a row. A bot that is getting away never swings, however close the mob.
     * @returns {Promise<boolean>} true if the bot moved away, false otherwise.
     * @example
     * await skills.avoidEnemies(bot, 8);
     **/
    bot.modes.pause('self_preservation'); // prevents damage-on-low-health from interrupting the bot
    let enemy = world.getNearestEntityWhere(bot, isEnemy, distance);
    // Soak 10 (R5): what the flee got away from, for an honest line at the end ("Moved 32 away" was
    // said even when the bot was caught).
    const firstPoint = enemy ? (enemiesPoint(bot, isEnemy, distance) ?? enemy.position) : null;
    let away = null; // the point the walk keeps away from
    let still = 0; // ticks in a row the pathfinder was not moving (reset when the goal is set again)
    let blocked = 0; // the same, never reset by a new goal: the flee is blocked (#497 review 3)
    let hitCornered = false; // soak 11 (A3): a cornered hit took the weapon into the main hand
    while (enemy) {
        // #444 review 3: away from all the enemies at once, not the nearest one: with a slime close
        // and a skeleton farther the nearest one changed, and so did the way, every tick. Each
        // enemy's weight is 1/d^2, so a near one counts most and a far one cannot pull the bot back
        // towards it. The goal is set again when that point moved, or (#449 review) when the
        // pathfinder has not moved for 2 ticks in a row (about 1 s; #453 review 4: not every tick,
        // which would restart a path still being computed): a failed flee path must not leave the
        // bot standing there.
        const point = enemiesPoint(bot, isEnemy, distance) ?? enemy.position;
        const stopped = !!away && bot.pathfinder.isMoving?.() === false;
        still = stopped ? still + 1 : 0;
        blocked = stopped ? blocked + 1 : 0;
        if (!away || away.distanceTo(point) > 1 || still >= 2) {
            away = point;
            still = 0;
            // Soak 10 (R5): a flee never digs ("Found destructive path" while fleeing: caught digging).
            const moves = guardedMovements(bot); // soak 17 T
            moves.canDig = false;
            bot.pathfinder.setMovements(moves);
            bot.pathfinder.setGoal(new pf.goals.GoalInvert(new pf.goals.GoalNear(point.x, point.y, point.z, distance + 1)));
        }
        await new Promise(resolve => setTimeout(resolve, 500));
        enemy = world.getNearestEntityWhere(bot, isEnemy, distance);
        if (bot.interrupt_code) {
            break;
        }
        if (enemy && blocked >= AVOID.blockedTicks && bot.entity.position.distanceTo(enemy.position) < 3 && canHit(enemy)) {
            await attackEntity(bot, enemy, false, { approach: false, rearm: false }); // (g): no walk toward it
            hitCornered = true;
        }
    }
    bot.pathfinder.stop();
    if (hitCornered) { try { await rearmWeapon(bot); } catch { /* soak 11 (A3): the weapon back in the off hand */ } }
    const got = firstPoint ? Math.round(bot.entity.position.distanceTo(firstPoint)) : distance;
    log(bot, !firstPoint || got >= distance ? `Moved ${distance} away from enemies.`
        : `Moved away from enemies, but only to ${got} blocks of the ${distance}${bot.interrupt_code ? ' (stopped)' : ''}.`);
    return true;
}

/**
 * Soak 5 (death 5): stop walking and swim up (hold jump) until the head is out of the water, at most
 * ms. Returns whether the head is out.
 */
export async function swimUp(bot, ms = 6000) {
    try { bot.pathfinder?.stop?.(); } catch { /* best effort */ }
    const headWet = () => names112.isWater(bot.blockAt(bot.entity.position.offset(0, 1, 0))?.name ?? '');
    bot.setControlState('jump', true);
    try {
        for (let waited = 0; headWet() && waited < ms && !bot.interrupt_code; waited += 100)
            await new Promise(resolve => setTimeout(resolve, 100));
    } finally {
        bot.setControlState('jump', false);
    }
    const out = !headWet();
    log(bot, out ? 'Swam up: head out of the water.' : 'Still under water after swimming up.');
    return out;
}

export async function stay(bot, seconds=30, { pauseSelfDefense = true } = {}) {
    /**
     * Stay in the current position until interrupted. Pauses the modes that would move it, but
     * never self_preservation (fire, lava, drowning, a falling block: #422 follow-up).
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} seconds, the number of seconds to stay. Defaults to 30. -1 for indefinite.
     * @param {{pauseSelfDefense?: boolean}} options, pauseSelfDefense false: self_defense keeps
     *   running (the model's stay, #424 review: only cowardice, whose flee contradicts a stay, pauses).
     * @returns {Promise<boolean>} true if the bot stayed, false otherwise.
     * @example
     * await skills.stay(bot);
     **/
    bot.modes.pause('unstuck');
    bot.modes.pause('cowardice');
    if (pauseSelfDefense) bot.modes.pause('self_defense');
    bot.modes.pause('hunting');
    bot.modes.pause('torch_placing');
    bot.modes.pause('item_collecting');
    let start = Date.now();
    while (!bot.interrupt_code && (seconds === -1 || Date.now() - start < seconds*1000)) {
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    log(bot, `Stayed for ${(Date.now() - start)/1000} seconds.`);
    return true;
}

export async function useDoor(bot, door_pos=null) {
    /**
     * Use the door at the given position.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Vec3} door_pos, the position of the door to use. If null, the nearest door will be used.
     * @returns {Promise<boolean>} true if the door was used, false otherwise.
     * @example
     * let door = world.getNearestBlock(bot, "oak_door", 16).position;
     * await skills.useDoor(bot, door);
     **/
    if (!door_pos) {
        // 1.12 door names (B1); upstream read .position of a null result when a type was absent.
        for (let door_type of names112.WOODEN_DOORS) {
            const door = world.getNearestBlock(bot, door_type, 16);
            if (door) {
                door_pos = door.position;
                break;
            }
        }
    } else {
        door_pos = Vec3(door_pos.x, door_pos.y, door_pos.z);
    }
    if (!door_pos) {
        log(bot, `Could not find a door to use.`);
        return false;
    }

    bot.pathfinder.setGoal(new pf.goals.GoalNear(door_pos.x, door_pos.y, door_pos.z, 1));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    while (bot.pathfinder.isMoving()) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    
    let door_block = bot.blockAt(door_pos);
    await bot.lookAt(door_pos);
    if (!names112.isDoorOpen(bot, door_block))
        await bot.activateBlock(door_block);
    
    bot.setControlState("forward", true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    bot.setControlState("forward", false);
    await bot.activateBlock(door_block);

    log(bot, `Used door at ${door_pos}.`);
    return true;
}

/**
 * Round 17 P (rotn-data, the lead's addendum; #645 review 1): the Scroll of New Life is used: {pos, at, by} or null.
 * The night routine's record (bot.rotnScrollUsed), else no scroll held: the mod gives it once at the first join, and an
 * unused one survives death, so none held means used (memory.json is not reloaded on the CX23: load_memory is false).
 */
export function scrollUsedOn(bot) {
    if (bot?.rotnScrollUsed) return bot.rotnScrollUsed;
    // #645 nit: one test for every place it may be (the inventory, the off hand, the cursor).
    const isScroll = (i) => /(^|:)spawnscroll$/.test(i?.name ?? '') && /lifescroll/.test(i?.name ?? '');
    const held = carriedItems(bot).some(isScroll) || isScroll(inv.cursorStack(bot));
    if (!bot?.inventory || held) return null;
    return { pos: null, at: null, by: 'no Scroll of New Life held' };
}
/** The model's line for a bed refused because the scroll is used. */
export function bedRefusalText(used) {
    const where = used?.pos ? ` at ${used.pos.x}, ${used.pos.y}, ${used.pos.z}` : '';
    return `Not using a bed: the Scroll of New Life is used${where ? ` (your respawn point is${where})` : ''}${used?.by && !used.pos ? ` (${used.by})` : ''}, and sleeping in a bed would end its respawn point for good (and a Zombie Player rises at every death again). Shelter for the night instead.`;
}

export async function goToBed(bot) {
    /**
     * Sleep in the nearest bed.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the bed was found, false otherwise.
     * @example
     * await skills.goToBed(bot);
     **/
    // #645 review 6: refused here too (npc/controller.js calls this directly), once the scroll is used.
    const used = scrollUsedOn(bot);
    if (used) { log(bot, bedRefusalText(used)); return false; }
    const beds = bot.findBlocks({
        matching: (block) => {
            return block.name?.includes('bed');
        },
        maxDistance: 32,
        count: 1
    });
    if (beds.length === 0) {
        log(bot, `Could not find a bed to sleep in.`);
        return false;
    }
    let loc = beds[0];
    await goToPosition(bot, loc.x, loc.y, loc.z);
    const bed = bot.blockAt(loc);
    await bot.sleep(bed);
    log(bot, `You are in bed.`);
    bot.modes.pause('unstuck');
    while (bot.isSleeping) {
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    log(bot, `You have woken up.`);
    return true;
}

export async function tillAndSow(bot, x, y, z, seedType=null) {
    /**
     * Till the ground at the given position and plant the given seed type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate to till.
     * @param {number} y, the y coordinate to till.
     * @param {number} z, the z coordinate to till.
     * @param {string} plantType, the type of plant to plant. Defaults to none, which will only till the ground.
     * @returns {Promise<boolean>} true if the ground was tilled, false otherwise.
     * @example
     * let position = world.getPosition(bot);
     * await skills.tillAndSow(bot, position.x, position.y - 1, position.x, "wheat");
     **/
    let pos = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    let block = bot.blockAt(pos);
    log(bot, `Planting ${seedType} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);

    if (bot.modes.isOn('cheat')) {
        let to_remove = ['_seed', '_seeds'];
        for (let remove of to_remove) {
            if (seedType.endsWith(remove)) {
                seedType = seedType.replace(remove, '');
            }
        }
        placeBlock(bot, 'farmland', x, y, z);
        placeBlock(bot, seedType, x, y+1, z);
        return true;
    }

    if (block.name !== names112.GRASS_BLOCK && block.name !== 'dirt' && block.name !== 'farmland') {
        log(bot, `Cannot till ${block.name}, must be grass or dirt.`);
        return false;
    }
    let above = bot.blockAt(new Vec3(x, y+1, z));
    if (above.name !== 'air') {
        if (block.name === 'farmland') {
            log(bot, `Land is already farmed with ${above.name}.`);
            return true;
        }
        let broken = await breakBlockAt(bot, x, y+1, z);
        if (!broken) {
            log(bot, `Cannot cannot break above block to till.`);
            return false;
        }
    }
    // if distance is too far, move to the block
    if (bot.entity.position.distanceTo(block.position) > 4.5) {
        let pos = block.position;
        bot.pathfinder.setMovements(guardedMovements(bot)); // soak 17 T (goToGoal sets its own)
        await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
    }
    if (block.name !== 'farmland') {
        let hoe = bot.inventory.items().find(item => item.name.includes('hoe'));
        let to_equip = hoe?.name || 'diamond_hoe';
        if (!await equip(bot, to_equip)) {
            log(bot, `Cannot till, no hoes.`);
            return false;
        }
        await bot.activateBlock(block);
        log(bot, `Tilled block x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    }
    
    if (seedType) {
        if (seedType.endsWith('seed') && !seedType.endsWith('seeds'))
            seedType += 's'; // fixes common mistake
        let equipped_seeds = await equip(bot, seedType);
        if (!equipped_seeds) {
            log(bot, `No ${seedType} to plant.`);
            return false;
        }

        await bot.activateBlock(block);
        log(bot, `Planted ${seedType} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    }
    return true;
}

export async function activateNearestBlock(bot, type) {
    /**
     * Activate the nearest block of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} type, the type of block to activate.
     * @returns {Promise<boolean>} true if the block was activated, false otherwise.
     * @example
     * await skills.activateNearestBlock(bot, "lever");
     * **/
    // G4 #5: never a hazard plant (the hawthorn's right-click poisons and hurts; poison ivy, thorns).
    const all = world.getNearestBlocks(bot, type, 16, 16).filter(Boolean);
    const refused = all.map(b => rightClickRefusal(b) ?? (touchHazards(b).length ? `${b.name} is a hazard plant: never touch it` : null));
    let block = all.find((b, i) => !refused[i]) ?? null;
    if (!block) {
        log(bot, refused.find(Boolean) ? `Not activating ${type}: ${refused.find(Boolean)}.` : `Could not find any ${type} to activate.`);
        return false;
    }
    if (bot.entity.position.distanceTo(block.position) > 4.5) {
        let pos = block.position;
        bot.pathfinder.setMovements(guardedMovements(bot)); // soak 17 T (goToGoal sets its own)
        await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
    }
    await bot.activateBlock(block);
    log(bot, `Activated ${type} at x:${block.position.x.toFixed(1)}, y:${block.position.y.toFixed(1)}, z:${block.position.z.toFixed(1)}.`);
    return true;
}

/** The player bases the bot knows (agent.js sets bot.rotnBases from its memory), or []. */
function forageBases(bot) {
    try { return bot.rotnBases?.() ?? []; } catch { return []; }
}

/** Bounds of one forage run (G4 #5): at most `max` blocks, `totalMs` in all, `walkMs` per walk. */
export const FORAGE_RUN = { max: 6, totalMs: 90_000, walkMs: 20_000, settleMs: 1500, checkMs: 250 };
/** Soak 21 S21a (1): the empty forage spots kept (bot.rotnForageMisses): those of the last keepMs (FORAGE_AGAIN), at most max. */
export const FORAGE_MISSES = { keepMs: 10 * 60_000, max: 16 };

const isBoneMeal = (item) => item?.name === 'dye' && item.metadata === 15;
const BREAK_HAND_OFF = /shears|_axe$|_hoe$/; // a held tool that could take a plant whole

/**
 * Get the food from one forage target ({ block, how } from foraging.forageTarget): walk near
 * (plant-safe, no digging), check the block again, then right-click it (a berry bush; never with
 * bone meal in hand, which would grow it instead) or break it (an herb, a garden; never sneaking:
 * a garden broken while sneaking drops itself), and pick up the drops. Returns 'ok', 'changed'
 * (it is no longer ready), 'unreachable', 'interrupted' or 'failed'.
 */
export async function forageOne(bot, target, run = currentRun(bot), limits = {}) {
    const L = { ...FORAGE_RUN, ...limits };
    const pos = target.block.position;
    if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > FORAGE.reach + 0.5) {
        let walked;
        try {
            walked = await within(bot, goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, FORAGE.reach), { canDig: false }), L.walkMs, () => stopWalking(bot));
        } catch {
            walked = false;
        }
        if (run.aborted || bot.interrupt_code) return 'interrupted';
        if (walked !== true || bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > FORAGE.reach + 1.5) return 'unreachable';
    }
    const block = bot.blockAt(pos);
    const info = forageInfo(block);
    if (usable(info) !== target.how || info.block !== target.info.block) return 'changed';
    try {
        if (target.how === 'right-click') {
            if (isBoneMeal(bot.heldItem)) await bot.unequip('hand');
            if (isBoneMeal(bot.heldItem)) return 'failed';
            await bot.activateBlock(block);
            const until = Date.now() + L.settleMs;
            while (Date.now() < until && bot.blockAt(pos)?.metadata === block.metadata) await new Promise(r => setTimeout(r, L.checkMs));
            if (bot.blockAt(pos)?.metadata === block.metadata) return 'failed';
        } else {
            bot.setControlState?.('sneak', false);
            if (bot.heldItem && BREAK_HAND_OFF.test(bot.heldItem.name)) { try { await bot.unequip('hand'); } catch { /* breaks it anyway: by hand or not, a plant breaks at once */ } }
            await bot.dig(block, true);
            await new Promise(r => setTimeout(r, L.checkMs));
        }
    } catch (err) {
        if (run.aborted || bot.interrupt_code) return 'interrupted';
        log(bot, `Could not forage ${info.block}: ${err?.message ?? err}.`);
        return 'failed';
    }
    if (target.how === 'break') await pickupNearbyItems(bot);
    return 'ok';
}

/** Round 17 K2: forageNearby's result, {ok, code, why, where}, for !forage; forageNearby stays boolean (modes, the food run). */
export function forageNearbyResult(bot, opts = {}) {
    return resultOf(bot, () => forageNearby(bot, opts), ['forage']);
}

export async function forageNearby(bot, { max = FORAGE_RUN.max, keepGoing = () => true, limits = {}, radius = FORAGE.radius } = {}) {
    /**
     * Gather ripe wild food near the bot (G4 #5, rotn-data forageFood): right-click Rustic wildberry
     * bushes that have berries, break ripe wild herbs and HarvestCraft gardens. Never a bare bush or
     * an unripe herb, never the hawthorn, poison ivy or thorns, never avoided food, never a crop that
     * may be a player's (near fences, farmland, chests, torches or a known base). Bounded by
     * FORAGE_RUN (max blocks, total time).
     * @param {MinecraftBot} bot
     * @returns {Promise<boolean>} true if any food was gained.
     **/
    const L = { ...FORAGE_RUN, ...limits };
    const run = currentRun(bot);
    const start = Date.now();
    const bases = forageBases(bot);
    const before = {};
    for (const item of bot.inventory.items()) { const k = inventoryKey(item) ?? item.name; before[k] = (before[k] ?? 0) + item.count; }
    const skipped = [];
    let done = 0, failed = 0, timedOut = false, exhausted = false;
    while (done + failed < max) {
        if (run.aborted || bot.interrupt_code || !keepGoing()) break;
        if (Date.now() - start >= L.totalMs) { timedOut = true; break; }
        const target = forageTarget(bot, { bases, skipped, radius }); // soak 14 (F1): the night food run looks 16 blocks out
        if (!target) { exhausted = true; break; } // #702 review 1: only this is "nothing here"
        const r = await forageOne(bot, target, run, L);
        if (r === 'interrupted') break;
        if (r === 'ok') done++;
        else {
            failed++;
            markTried(bot, target.block.position); // left alone for a while: no loop on one block
            if (r === 'unreachable') log(bot, `Could not reach the ${target.info.block} at ${posText(target.block.position)}.`);
        }
    }
    const gained = {};
    for (const item of bot.inventory.items()) { const k = inventoryKey(item) ?? item.name; gained[k] = (gained[k] ?? 0) + item.count; }
    const got = Object.entries(gained).map(([k, n]) => [k, n - (before[k] ?? 0)]).filter(([, n]) => n > 0);
    if (skipped.length) log(bot, `Left alone (may be a player's): ${[...new Set(skipped)].slice(0, 2).join('; ')}.`);
    // Round 17 K2 (soak 17: 8 of 9 !forage found nothing, dl17:1449 on the same spot 19 s later): what was seen and not
    // taken (dl17:2786 "there's a brown mushroom right here"), and the spot, for !forage's canRun (FORAGE_AGAIN).
    // #702 review 1: only when the targets were exhausted (no target left in the radius). A forage that never looked
    // (the caller's keepGoing false, a stop, the time limit, the first target interrupted) is no miss: no refusal of the
    // spot, no Recent failure.
    if (done === 0 && failed === 0 && !exhausted) {
        const interrupted = !timedOut && (run.aborted || bot.interrupt_code);
        const stop = timedOut ? `the time limit of ${secsText(L.totalMs)}` : interrupted ? 'interrupted' : 'stopped by its caller';
        // Its own code: 'interrupted' is never a Recent failure (commands/index.js), 'stopped' is no nothing-ripe.
        fail(bot, interrupted ? 'interrupted' : 'stopped', `Foraging stopped before any block (${stop}).`, null, 'forage');
    } else if (done === 0 && failed === 0) {
        const p = bot.entity?.position;
        bot.rotnForageMiss = p ? { pos: { x: p.x, y: p.y, z: p.z }, at: Date.now(), radius } : null;
        // Soak 21 S21a (1): every empty spot of the last FORAGE_MISSES.keepMs, not only the newest (00:01:40 foraged ~10
        // blocks from the 23:59:20 miss: the 00:00:13 miss 45 blocks off had overwritten it). The newest stays as
        // bot.rotnForageMiss (the same object).
        if (bot.rotnForageMiss) {
            const miss = bot.rotnForageMiss;
            bot.rotnForageMisses = [...(bot.rotnForageMisses ?? []).filter(m => Number.isFinite(m?.at) && miss.at - m.at < FORAGE_MISSES.keepMs), miss].slice(-FORAGE_MISSES.max);
        }
        let seen = '';
        try { seen = forageSeenText(bot, { radius }); } catch { seen = ''; }
        fail(bot, 'nothing-ripe', `No ripe wild food within ${radius} blocks (wildberry bushes with berries, ripe herbs, HarvestCraft gardens).${seen}`, null, 'forage');
    }
    else {
        if (got.length) {
            // Food here after all: no refusal of this spot (S21a: nor of an older empty spot whose radius covers here).
            bot.rotnForageMiss = null;
            const p = bot.entity?.position;
            if (p) bot.rotnForageMisses = (bot.rotnForageMisses ?? []).filter(m => m?.pos && Math.hypot(p.x - m.pos.x, p.y - m.pos.y, p.z - m.pos.z) >= (m.radius ?? 24));
        }
        log(bot, `Foraged ${done} block${done === 1 ? '' : 's'}${got.length ? `: got ${got.map(([k, n]) => `${n} ${k}`).join(', ')}` : ', got nothing'}${timedOut ? ` (time limit of ${secsText(L.totalMs)} reached)` : ''}.`);
    }
    return got.length > 0;
}

/**
 * Helper function to find and navigate to a villager for trading
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager
 * @returns {Promise<Object|null>} the villager entity if found and reachable, null otherwise
 */
async function findAndGoToVillager(bot, id) {
    id = id+"";
    const entity = bot.entities[id];
    
    if (!entity) {
        log(bot, `Cannot find villager with id ${id}`);
        let entities = world.getNearbyEntities(bot, 16);
        let villager_list = "Available villagers:\n";
        for (let entity of entities) {
            if (entity.name === 'villager') {
                if (mc.isBaby(entity)) {
                    villager_list += `${entity.id}: baby villager\n`;
                } else {
                    const profession = world.getVillagerProfession(entity);
                    villager_list += `${entity.id}: ${profession}\n`;
                }
            }
        }
        if (villager_list === "Available villagers:\n") {
            log(bot, "No villagers found nearby.");
            return null;
        }
        log(bot, villager_list);
        return null;
    }
    
    if (entity.entityType !== bot.registry.entitiesByName.villager.id) {
        log(bot, 'Entity is not a villager');
        return null;
    }
    
    if (mc.isBaby(entity)) {
        log(bot, 'This is either a baby villager or a villager with no job - neither can trade');
        return null;
    }
    
    const distance = bot.entity.position.distanceTo(entity.position);
    if (distance > 4) {
        log(bot, `Villager is ${distance.toFixed(1)} blocks away, moving closer...`);
        try {
            bot.modes.pause('unstuck');
            const goal = new pf.goals.GoalFollow(entity, 2);
            await goToGoal(bot, goal);
            
            
            log(bot, 'Successfully reached villager');
        } catch (err) {
            log(bot, 'Failed to reach villager - pathfinding error or villager moved');
            console.log(err);
            return null;
        } finally {
            bot.modes.unpause('unstuck');
        }
    }
    
    return entity;
}

/**
 * Show available trades for a specified villager
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager to show trades for
 * @returns {Promise<boolean>} true if trades were shown successfully, false otherwise
 * @example
 * await skills.showVillagerTrades(bot, "123");
 */
export async function showVillagerTrades(bot, id) {
    const villagerEntity = await findAndGoToVillager(bot, id);
    if (!villagerEntity) {
        return false;
    }
    
    try {
        const villager = await bot.openVillager(villagerEntity);
        
        if (!villager.trades || villager.trades.length === 0) {
            log(bot, 'This villager has no trades available - might be sleeping, a baby, or jobless');
            villager.close();
            return false;
        }
        
        log(bot, `Villager has ${villager.trades.length} available trades:`);
        stringifyTrades(bot, villager.trades).forEach((trade, i) => {
            const tradeInfo = `${i + 1}: ${trade}`;
            console.log(tradeInfo);
            log(bot, tradeInfo);
        });
        
        villager.close();
        return true;
    } catch (err) {
        log(bot, 'Failed to open villager trading interface - they might be sleeping, a baby, or jobless');
        console.log('Villager trading error:', err.message);
        return false;
    }
}

/**
 * Trade with a specified villager
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager to trade with
 * @param {number} index - the index (1-based) of the trade to execute
 * @param {number} count - how many times to execute the trade (optional)
 * @returns {Promise<boolean>} true if trade was successful, false otherwise
 * @example
 * await skills.tradeWithVillager(bot, "123", "1", "2");
 */
export async function tradeWithVillager(bot, id, index, count) {
    const villagerEntity = await findAndGoToVillager(bot, id);
    if (!villagerEntity) {
        return false;
    }
    
    try {
        const villager = await bot.openVillager(villagerEntity);
        
        if (!villager.trades || villager.trades.length === 0) {
            log(bot, 'This villager has no trades available - might be sleeping, a baby, or jobless');
            villager.close();
            return false;
        }
        
        const tradeIndex = parseInt(index) - 1; // Convert to 0-based index
        const trade = villager.trades[tradeIndex];
        
        if (!trade) {
            log(bot, `Trade ${index} not found. This villager has ${villager.trades.length} trades available.`);
            villager.close();
            return false;
        }
        
        if (trade.disabled) {
            log(bot, `Trade ${index} is currently disabled`);
            villager.close();
            return false;
        }

        const item_2 = trade.inputItem2 ? stringifyItem(bot, trade.inputItem2)+' ' : '';
        log(bot, `Trading ${stringifyItem(bot, trade.inputItem1)} ${item_2}for ${stringifyItem(bot, trade.outputItem)}...`);
        
        const maxPossibleTrades = trade.maximumNbTradeUses - trade.nbTradeUses;
        const requestedCount = count;
        const actualCount = Math.min(requestedCount, maxPossibleTrades);
        
        if (actualCount <= 0) {
            log(bot, `Trade ${index} has been used to its maximum limit`);
            villager.close();
            return false;
        }
        
        if (!hasResources(villager.slots, trade, actualCount)) {
            log(bot, `Don't have enough resources to execute trade ${index} ${actualCount} time(s)`);
            villager.close();
            return false;
        }
        
        log(bot, `Executing trade ${index} ${actualCount} time(s)...`);
        
        try {
            await bot.trade(villager, tradeIndex, actualCount);
            log(bot, `Successfully traded ${actualCount} time(s)`);
            villager.close();
            return true;
        } catch (tradeErr) {
            log(bot, 'An error occurred while trying to execute the trade');
            console.log('Trade execution error:', tradeErr.message);
            villager.close();
            return false;
        }
    } catch (err) {
        log(bot, 'Failed to open villager trading interface');
        console.log('Villager interface error:', err.message);
        return false;
    }
}

function hasResources(window, trade, count) {
    const first = enough(trade.inputItem1, count);
    const second = !trade.inputItem2 || enough(trade.inputItem2, count);
    return first && second;

    function enough(item, count) {
        let c = 0;
        window.forEach((element) => {
            if (element && element.type === item.type && element.metadata === item.metadata) {
                c += element.count;
            }
        });
        return c >= item.count * count;
    }
}

function stringifyTrades(bot, trades) {
    return trades.map((trade) => {
        let text = stringifyItem(bot, trade.inputItem1);
        if (trade.inputItem2) text += ` & ${stringifyItem(bot, trade.inputItem2)}`;
        if (trade.disabled) text += ' x '; else text += ' » ';
        text += stringifyItem(bot, trade.outputItem);
        return `(${trade.nbTradeUses}/${trade.maximumNbTradeUses}) ${text}`;
    });
}

function stringifyItem(bot, item) {
    if (!item) return 'nothing';
    let text = `${item.count} ${item.displayName}`;
    if (item.nbt && item.nbt.value) {
        const ench = item.nbt.value.ench;
        const StoredEnchantments = item.nbt.value.StoredEnchantments;
        const Potion = item.nbt.value.Potion;
        const display = item.nbt.value.display;

        if (Potion) text += ` of ${Potion.value.replace(/_/g, ' ').split(':')[1] || 'unknown type'}`;
        if (display) text += ` named ${display.value.Name.value}`;
        if (ench || StoredEnchantments) {
            text += ` enchanted with ${(ench || StoredEnchantments).value.value.map((e) => {
                const lvl = e.lvl.value;
                const id = e.id.value;
                return bot.registry.enchantments[id].displayName + ' ' + lvl;
            }).join(' ')}`;
        }
    }
    return text;
}

export async function digDown(bot, distance = 10) {
    /**
     * Digs down a specified distance. Will stop if it reaches lava, water, or a fall of >=4 blocks below the bot.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {int} distance, distance to dig down.
     * @returns {Promise<boolean>} true if successfully dug all the way down.
     * @example
     * await skills.digDown(bot, 10);
     **/

    let start_block_pos = bot.blockAt(bot.entity.position).position;
    for (let i = 1; i <= distance; i++) {
        const targetBlock = bot.blockAt(start_block_pos.offset(0, -i, 0));
        let belowBlock = bot.blockAt(start_block_pos.offset(0, -i-1, 0));

        if (!targetBlock || !belowBlock) {
            log(bot, `Dug down ${i-1} blocks, but reached the end of the world.`);
            return true;
        }

        // Check for lava, water
        if (names112.isLiquid(targetBlock.name) || names112.isLiquid(belowBlock.name)) {
            log(bot, `Dug down ${i-1} blocks, but reached ${belowBlock ? belowBlock.name : '(lava/water)'}`)
            return false;
        }

        const MAX_FALL_BLOCKS = 2;
        let num_fall_blocks = 0;
        for (let j = 0; j <= MAX_FALL_BLOCKS; j++) {
            if (!belowBlock || belowBlock.name !== 'air') {
                break;
            }
            num_fall_blocks++;
            belowBlock = bot.blockAt(belowBlock.position.offset(0, -1, 0));
        }
        if (num_fall_blocks > MAX_FALL_BLOCKS) {
            log(bot, `Dug down ${i-1} blocks, but reached a drop below the next block.`);
            return false;
        }

        // Soak 5 (00:59): the model's !digDown broke 8 trunk shells of the giant spruce it stood on
        // (a trunk shell or branch fells the whole tree); the tree descent digs leaves only.
        if (isBranch(targetBlock) || isTrunkShell(targetBlock)) {
            log(bot, `Not digging down: ${targetBlock.name} at ${targetBlock.position.x}, ${targetBlock.position.y}, ${targetBlock.position.z} is part of a tree trunk or branch, and breaking it fells the whole tree. Dug down ${i-1} blocks. Dig only leaves to get down; the bot also climbs down a tree by itself before the agenda goes on.`);
            return false;
        }
        if (targetBlock.name === 'air') { // 1.12 has no cave_air (B1b)
            log(bot, 'Skipping air block');
            console.log(targetBlock.position);
            continue;
        }

        let dug = await breakBlockAt(bot, targetBlock.position.x, targetBlock.position.y, targetBlock.position.z);
        if (!dug) {
            log(bot, 'Failed to dig block at position:' + targetBlock.position);
            return false;
        }
    }
    log(bot, `Dug down ${distance} blocks.`);
    return true;
}

export async function goToSurface(bot, { run = null } = {}) {
    /**
     * Soak 16 (E, the lead): to the first open ground up the bot's column (escape.surfaceTarget: the ground under a
     * canopy, never the leaves), by the one escape (library/escape.js: the pathfinder with digging and pack scaffolding,
     * then stairs and pillars by hand; the day budget). Says what happened (escape.escapeText), never "Going to the
     * surface" after a failure (soak 15). Returns whether the bot is out.
     **/
    const esc = await import('./escape.js');
    // #624 review 5: on a tree (its leaves or branches under the feet) the ground is below: the canopy descent first
    // (#415), never a pillar on the leaves.
    if (standsOnTree(bot)) { try { await descendFromTree(bot); } catch { /* the escape says where it is */ } }
    if (esc.isOut(bot, null, true)) { log(bot, esc.escapeText({ out: true, how: 'already', at: bot.entity.position.floored(), ms: 0 })); return true; }
    const r = await (run ?? esc.escape)(bot, { budget: 'day', target: esc.surfaceTarget(bot) });
    log(bot, esc.escapeText(r));
    if (r?.out) bot.rotnTrapped = null;
    else if (!r?.interrupted) bot.rotnTrapped = { at: r?.at ?? bot.entity.position.floored(), since: bot.rotnTrapped?.since ?? Date.now(), checkedAt: Date.now() };
    return !!r?.out;
}

/**
 * Bounds for !useOn (skills-rotn; G3 batch A: !useOn("pyrotech:crude_axe", "log") walked to a log
 * and never returned, because pathfinder.goto has no time limit). The search looks at the few
 * nearest targets within `range`; each walk has `walkMs`; the whole use has `totalMs`.
 */
export const USE_ON_LIMITS = { range: 32, candidates: 4, walkMs: 20_000, totalMs: 60_000, settleMs: 1500, reach: 4.5 };

/**
 * The total time one goToGoal walk may take (G3 smoke C+D). 3 min covers a 512-block
 * !searchForBlock walk with detours; every goTo* skill and command walks through goToGoal.
 */
/** How long a cancelled step may take to end before the skill moves on (#224 review 2). */
const STOP_SETTLE_MS = 5000;

/** collectBlock (G3 review of #221): per block, and for the whole run (!collectBlocks has 10 min). */
// handFirstRadius, speciesDetour (blocks) and freeMisses: the #311 review's bounds on the stick
// search (dead bushes near, not a walk; a species preference only between trees about as close;
// at most this many zero-yield breaks that use no attempt). unreachableLeaves: G3 round 9 B, leaves
// that passed the ground check but were out of reach after the walk use no attempt, at most this
// many per collect, then no more leaves in it; each is not tried again for unreachableMs.
// unreachableTargets: G3 round 10 B, any other target the walk did not reach (or whose walk threw
// the pathfinder's Timeout or NoPath) uses no attempt, at most this many per collect; each is not
// tried again for unreachableMs. deathSpotMs: CX23 soak, no target within DEATH_SPOT_RADIUS of a
// death spot this recent (a player zombie rose there).
// mineHandRadius, mineCandidates (soak 16 R): for an item with by-hand and mined blocks (rocks), the loose ones are
// searched this far before any is mined; at most this many mined candidates are checked for a way out per target.
// freeMissMax, freeMissMs, lowYieldMean (soak 18 S18b): the free misses scaled for a rule of low mean yield (grass
// for tinder, mean 0.077) are at most freeMissMax and count for freeMissMs from the first; a rule below lowYieldMean
// gets its odds on the collect's last line.
export const COLLECT_LIMITS = { blockMs: 90_000, totalMs: 8 * 60_000, handFirstRadius: 24, speciesDetour: 16, freeMisses: 6,
    freeMissMax: 60, freeMissMs: 3 * 60_000, lowYieldMean: 0.5,
    unreachableLeaves: 3, unreachableMs: 10 * 60_000, unreachableTargets: 3, deathSpotMs: 20 * 60_000, mineHandRadius: 48, mineCandidates: 8, exposeChecks: 262_144,
    // #670 nit 2: the way-out checks (a walkableExit search and a walk back each) for surface targets below the floor.
    wayChecks: 64 };

/**
 * The command run this skill belongs to (#224 review 1). A command that hit its total limit
 * (actions.js withinLimit) is marked aborted; it has already reported failure. A skill whose
 * await settles only after that (a late chest window) checks this after its awaits and stops,
 * closing what it opened. The interrupt flag cannot be used: the next command clears it.
 */
export function currentRun(bot) {
    // `in` first: a bot without the property (a strict test double) is never read for it.
    return (bot && 'action_run' in bot ? bot.action_run : null) ?? { aborted: false };
}
function closeQuietly(bot, window) {
    try { if (typeof window?.close === 'function') window.close(); else bot.closeWindow?.(window); } catch { /* best effort */ }
}

export const GO_TO_LIMITS = { totalMs: 180_000, stepMs: 15_000, fleeMs: 30_000, planMs: 5000 };

/**
 * A path search of up to ms (soak 8, the lead's escape plan): pathfinder.getPathTo computes one tick
 * (tickTimeout, 40 ms) and returns 'partial'; this goes on tick by tick through getPathFromTo,
 * yielding to the event loop between ticks, until 'success', 'noPath' or 'timeout'. Without
 * getPathFromTo (an older pathfinder, the tests' fakes) it is getPathTo. Returns the result or null.
 */
export async function planPath(bot, movements, goal, ms) {
    const pathfinder = bot.pathfinder;
    if (typeof pathfinder?.getPathFromTo !== 'function') return pathfinder?.getPathTo?.(movements, goal, ms) ?? null;
    movements.updateLavaAvoidance?.();
    let result = null;
    for (const { result: r } of pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout: ms })) {
        result = r;
        if (r.status !== 'partial') break;
        await new Promise(resolve => setImmediate(resolve));
    }
    return result;
}

/**
 * A raw pathfinder.goto with a time limit (stepMs for a step in a fight or a step back from a
 * placed block, fleeMs for moving away from an entity). At the limit the walk is stopped; returns
 * true, or TIMED_OUT. A goto that fails still throws, as before.
 */
async function boundedGoto(bot, goal, ms) {
    const walked = await within(bot, bot.pathfinder.goto(goal), ms, () => stopWalking(bot));
    return walked === TIMED_OUT ? TIMED_OUT : true;
}

const TIMED_OUT = Symbol('timed out');
/** How often within() looks for a stop (bot.interrupt_code). */
export const STOP_POLL_MS = 100;
/**
 * The promise's value, or TIMED_OUT after `ms` (then `onTimeout` runs). A later rejection is swallowed.
 * Soak 9 (net-forge's analysis): also ended by a stop (bot.interrupt_code), polled every
 * STOP_POLL_MS, the same way (onTimeout, TIMED_OUT): Mindcraft kills the process when an action
 * outlives its stop by 10 s, and a collect's block limit is 90 s.
 */
function within(bot, promise, ms, onTimeout = () => {}) {
    let timer, poll;
    const limit = new Promise(resolve => {
        // Resolve first: onTimeout (a pathfinder stop) rejects the work, which must not win the race.
        const end = () => { resolve(TIMED_OUT); try { onTimeout(); } catch { /* best effort */ } };
        timer = setTimeout(end, Math.max(0, ms));
        if (bot) poll = setInterval(() => { if (bot.interrupt_code) end(); }, STOP_POLL_MS);
    });
    const work = Promise.resolve(promise);
    work.catch(() => {});
    return Promise.race([work, limit]).finally(() => { clearTimeout(timer); clearInterval(poll); });
}
function stopWalking(bot) {
    try { bot.pathfinder?.stop?.(); } catch { /* best effort */ }
    try { bot.pathfinder?.setGoal?.(null); } catch { /* best effort */ }
}
/** {name[:meta]: count} over every inventory slot. */
function slotCounts(bot) {
    const counts = {};
    for (const it of inv.everyStack(bot)) {
        if (!it || !it.name || !(it.count > 0)) continue;
        const key = it.metadata ? `${it.name}:${it.metadata}` : it.name;
        counts[key] = (counts[key] || 0) + it.count;
    }
    return counts;
}
function gains(before, after) {
    return Object.entries(after).filter(([k, n]) => n > (before[k] || 0)).map(([k, n]) => `${n - (before[k] || 0)} ${k}`);
}
const secsText = (ms) => `${+(ms / 1000).toFixed(1)} s`;
const posText = (p) => `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}`;

/**
 * Walk to a block and use the tool on it, every step bounded. Returns one of
 * 'used' (an item was gained or the block changed), 'no_effect', 'unreachable', 'blocked',
 * 'no_tool', 'interrupted', 'timeout'.
 */
async function useToolOnBlockBounded(bot, toolName, block, L, left) {
    const where = posText(block.position);
    const distance = toolName === 'water_bucket' && !names112.isLava(block.name) ? 1.5 : 2;
    const walkMs = Math.min(L.walkMs, left());
    const walk = await within(bot, goToPosition(bot, block.position.x, block.position.y, block.position.z, distance),
        walkMs, () => stopWalking(bot));
    if (bot.interrupt_code) return 'interrupted';
    const headPos = () => bot.entity.position.offset(0, bot.entity.height ?? 1.62, 0);
    const center = block.position.offset(0.5, 0.5, 0.5);
    if (walk === TIMED_OUT || headPos().distanceTo(center) > L.reach) {
        log(bot, `Could not reach the ${block.name} at ${where}${walk === TIMED_OUT ? ` within ${secsText(walkMs)}` : ''}.`);
        // A walk cut short by the total limit means time is up.
        return walk === TIMED_OUT && walkMs < L.walkMs ? 'timeout' : 'unreachable';
    }
    if (await within(bot, bot.lookAt(center), left()) === TIMED_OUT) return 'timeout';
    const blockInView = bot.blockAtCursor?.(5);
    if (blockInView && !blockInView.position.equals(block.position)
        && blockInView.position.distanceTo(headPos()) < block.position.distanceTo(headPos())) {
        log(bot, `Block ${blockInView.name} is in the way of the ${block.name} at ${where}.`);
        return 'blocked';
    }
    const equipped = await within(bot, equip(bot, toolName), left());
    if (equipped === TIMED_OUT) return 'timeout';
    if (!equipped) { log(bot, `Could not equip ${toolName}.`); return 'no_tool'; }

    const before = slotCounts(bot);
    const was = { name: block.name, metadata: block.metadata };
    const use = toolName.includes('bucket') ? bot.activateItem() : bot.activateBlock(block);
    if (await within(bot, use, left()) === TIMED_OUT) return 'timeout';
    // The result: an inventory gain, or the block changed (a debarked log, a tilled field).
    const until = Date.now() + Math.min(L.settleMs, Math.max(0, left()));
    let gained = [], now = null;
    for (;;) {
        gained = gains(before, slotCounts(bot));
        now = bot.blockAt(block.position);
        if (gained.length || !now || now.name !== was.name || now.metadata !== was.metadata || Date.now() >= until) break;
        await new Promise(r => setTimeout(r, 100));
    }
    const changed = !now || now.name !== was.name || now.metadata !== was.metadata;
    if (gained.length) log(bot, `Used ${toolName} on ${block.name} at ${where}: gained ${gained.join(', ')}.`);
    else if (changed) log(bot, `Used ${toolName} on ${block.name} at ${where}: it is now ${now ? now.name : 'gone'}; no item gained (not a plank or any other item yet).`);
    else log(bot, `Used ${toolName} on ${block.name} at ${where}: no effect (no item gained, the block is unchanged).`);
    return gained.length || changed ? 'used' : 'no_effect';
}

export async function useToolOn(bot, toolName, targetName, limits = {}) {
    /**
     * Equip a tool and use it on the nearest target. Bounded (USE_ON_LIMITS): a few nearest
     * targets within range, a time limit per walk and in total; a block use is judged by the
     * inventory gain or the block's change.
     * True does not mean an item was gained: a block change alone (debarking a log) is a success
     * too. A caller that needs an item counts the inventory itself; the agenda judges its steps
     * from the inventory only (first_plank needs a plankWood item; a debarked log is logWood).
     * @param {MinecraftBot} bot
     * @param {string} toolName - item name of the tool to equip, or "hand" for no tool.
     * @param {string} targetName - entity type, block type, or "nothing" for no target
     * @returns {Promise<boolean>} true if action succeeded
     */
    const L = { ...USE_ON_LIMITS, ...limits };
    if (spawnScrollRefused(bot, toolName)) return false; // soak 10 (R6): never the model's
    const start = Date.now();
    const left = () => L.totalMs - (Date.now() - start);
    if (toolName !== 'hand' && bot.game.gameMode !== 'creative'
        && !inv.findIn(inv.carried(bot), slot => itemMatches(slot, toolName))) {
        log(bot, `You do not have any ${toolName} to use.`);
        return false;
    }

    targetName = targetName.toLowerCase();
    // #571 review 3: within() ends on a stop too; then it was stopped, not the time limit.
    const timeUp = () => { log(bot, bot.interrupt_code ? 'useOn stopped (interrupted).' : `useOn failed: time limit of ${secsText(L.totalMs)} reached.`); return false; };
    if (targetName === 'nothing') {
        const equipped = await within(bot, equip(bot, toolName), left());
        if (equipped === TIMED_OUT) return timeUp();
        if (!equipped) {
            return false;
        }
        if (await within(bot, bot.activateItem(), left()) === TIMED_OUT) return timeUp();
        log(bot, `Used ${toolName}.`);
    } else if (world.isEntityType(targetName)) {
        const entity = world.getNearestEntityWhere(bot, e => e.name === targetName, L.range);
        if (!entity) {
            log(bot, `Could not find any ${targetName} within ${L.range} blocks.`);
            return false;
        }
        const walkMs = Math.min(L.walkMs, left());
        const walk = await within(bot, goToPosition(bot, entity.position.x, entity.position.y, entity.position.z),
            walkMs, () => stopWalking(bot));
        if (bot.interrupt_code) return false;
        if (walk === TIMED_OUT) {
            log(bot, `useOn failed: could not reach the ${targetName} within ${secsText(walkMs)}${walkMs < L.walkMs ? ` (the ${secsText(L.totalMs)} limit)` : ''}.`);
            return false;
        }
        const equipped = await within(bot, toolName === 'hand' ? Promise.resolve(bot.unequip('hand')).then(() => true) : equip(bot, toolName), left());
        if (equipped === TIMED_OUT) return timeUp();
        if (!equipped) return false;
        if (bot.interrupt_code) return false;
        if (await within(bot, bot.useOn(entity), left()) === TIMED_OUT) return timeUp();
        log(bot, `Used ${toolName} on ${targetName}.`);
    } else {
        let blocks;
        if (targetName === 'water' || targetName === 'lava') {
            // we want to get liquid source blocks, not flowing blocks
            // so search for blocks with metadata 0 (not flowing)
            blocks = world.getNearestBlocksWhere(bot, block => block.name === targetName && block.metadata === 0, L.range, L.candidates);
        }
        else {
            blocks = world.getNearestBlocks(bot, targetName, L.range, L.candidates);
        }
        blocks = (blocks || []).filter(Boolean);
        // G4 #5: never a hazard plant (the hawthorn's right-click poisons and hurts; poison ivy, thorns).
        const hazard = blocks.map(b => rightClickRefusal(b) ?? (touchHazards(b).length ? `${b.name} is a hazard plant: never touch it` : null)).find(Boolean);
        blocks = blocks.filter(b => !rightClickRefusal(b) && !touchHazards(b).length);
        if (blocks.length === 0 && hazard) {
            log(bot, `useOn refused: ${hazard}.`);
            return false;
        }
        if (blocks.length === 0) {
            log(bot, `Could not find any ${targetName === 'water' || targetName === 'lava' ? 'source ' : ''}${targetName} within ${L.range} blocks.`);
            return false;
        }
        const unreachable = [];
        let timeUp = false, tried = 0;
        for (const block of blocks) {
            if (left() <= 0) { timeUp = true; break; }
            tried++;
            const r = await useToolOnBlockBounded(bot, toolName, block, L, left);
            if (r === 'used') return true;
            if (r === 'interrupted') return false;
            if (r === 'unreachable' || r === 'blocked') { unreachable.push(posText(block.position)); continue; }
            if (r === 'timeout' && bot.interrupt_code) { log(bot, 'useOn stopped (interrupted).'); return false; } // #571 review 3
            if (r === 'timeout') { timeUp = true; break; }
            return false; // no_effect, no_tool: another block of the same kind would do the same
        }
        stopWalking(bot);
        const secs = Math.round((Date.now() - start) / 1000);
        if (timeUp) log(bot, `useOn failed: time limit of ${secsText(L.totalMs)} reached (tried ${tried} of the ${blocks.length} nearest ${targetName}).`);
        else log(bot, `useOn failed: could not reach any of the ${blocks.length} nearest ${targetName} within ${L.range} blocks (${unreachable.join('; ')}) in ${secs} s.`);
        return false;
    }

    return true;
 }

 export async function useToolOnBlock(bot, toolName, block) {
    /**
     * Use a tool on a specific block.
     * @param {MinecraftBot} bot
     * @param {string} toolName - item name of the tool to equip, or "hand" for no tool.
     * @param {Block} block - the block reference to use the tool on.
     * @returns {Promise<boolean>} true if action succeeded
     */

    const distance = toolName === 'water_bucket' && !names112.isLava(block.name) ? 1.5 : 2;
    await goToPosition(bot, block.position.x, block.position.y, block.position.z, distance);
    await bot.lookAt(block.position.offset(0.5, 0.5, 0.5));

    // if block in view is closer than the target block, it is in our way. try to move closer
    const viewBlocked = () => {
        const blockInView = bot.blockAtCursor(5);
        const headPos = bot.entity.position.offset(0, bot.entity.height, 0);
        return blockInView && 
            !blockInView.position.equals(block.position) && 
            blockInView.position.distanceTo(headPos) < block.position.distanceTo(headPos);
    }
    const blockInView = bot.blockAtCursor(5);
    if (viewBlocked()) {
        log(bot, `Block ${blockInView.name} is in the way, moving closer...`);
        // choose random block next to target block, go to it
        const nearbyPos = block.position.offset(Math.random() * 2 - 1, 0, Math.random() * 2 - 1);
        await goToPosition(bot, nearbyPos.x, nearbyPos.y, nearbyPos.z, 1);
        await bot.lookAt(block.position.offset(0.5, 0.5, 0.5));
        if (viewBlocked()) {
            const blockInView = bot.blockAtCursor(5);
            log(bot, `Block ${blockInView.name} is in the way, not using ${toolName}.`);
            return false;
        }
    }

    const equipped = await equip(bot, toolName);

    if (!equipped) {
        log(bot, `Could not equip ${toolName}.`);
        return false;
    }
    if (toolName.includes('bucket')) {
        await bot.activateItem();
    }
    else {
        await bot.activateBlock(block);
    }
    log(bot, `Used ${toolName} on ${block.name}.`);
    return true;
 }
