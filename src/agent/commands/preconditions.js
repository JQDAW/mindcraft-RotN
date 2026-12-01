// Round 17 K (Fable S3, S6; /home/rv/k-plan-skills.md): command preconditions. A command may carry
// canRun(agent, ...args, context) -> {code, why} | why | null, which commands/index.js runs before perform: before the
// running action is stopped (runAsAction -> actions.runAction), before any walk or craft. A refusal is the command's
// output and goes into the memory's Recent failures with its why.
// Rules: canRun is synchronous and only reads (inventory, blocks, recipes, memos): no await, no path search, no
// Movements. An exception inside it counts as null: a bug in a precondition never blocks a command.
import * as mc from '../../utils/mcdata.js';
import * as world from '../library/world.js';
import { countItem } from '../library/rotn_names.js';
import { craftNeeds, describeNeeds, missingText } from '../library/craft_needs.js';
import { isGenericCobble, cobbleChoices, ROCKS_PER_COBBLE } from '../library/cobble.js';
import { TABLE_CHAIN } from '../library/pickaxe.js';
import { safeError } from '../safe_error.js';
import * as inv from '../library/inventory_view.js';
import { threatFor, hurtBy, hasWeapon, isUnreachable, UNREACHABLE } from '../library/threats.js';
import { isHuntableAnimal, isAnimal, tooWeakToHunt, HUNT_MIN_FOOD } from '../library/hunting.js';
import { animalsInSight, ENTITY_SIGHT } from '../library/entity_search.js';
import { threatOf } from '../../../packages/rotn-data/index.js';
import { EAT_NOW_AT, heldFoodPoints } from '../library/food.js';

/** How far craftRecipe looks for a crafting table (skills.craftRecipe's craftingTableRange). */
export const CRAFT_TABLE_RANGE = 16;

/**
 * A command's canRun, guarded: {code, why} or null. Not a function, a throw, a promise (an async canRun breaks the
 * rule) or an empty answer: null, and the command runs as before.
 */
export function checkCanRun(command, agent, args, context) {
    if (typeof command?.canRun !== 'function') return null;
    // K1 review 3: during an escape climb the state is about to change (a stair cell dug, a table made); the command
    // waits for the climb (action_manager ESCAPE_WAIT) as before and its skill judges the state after it.
    if (agent?.bot?.rotnClimbing === true) return null;
    let r = null;
    try {
        r = command.canRun(agent, ...(args ?? []), context);
    } catch (err) {
        console.warn(`[canRun] ${command.name}: the check threw (${safeError(err)}); the command runs.`);
        return null;
    }
    if (!r) return null;
    if (typeof r.then === 'function') {
        console.warn(`[canRun] ${command.name}: the check returned a promise (it must be synchronous); the command runs.`);
        return null;
    }
    if (typeof r === 'string') return { code: 'refused', why: r };
    return r.why ? { code: r.code ?? 'refused', why: String(r.why) } : null;
}

/** A perform hands its skill's {ok, code, why, where} to the command layer (commands/index.js reads context._k). */
export function noteResult(context, r) {
    if (context?._k && r && typeof r === 'object') context._k.result = r;
    return r;
}

/**
 * !craftRecipe's canRun, in craftRecipe's own order (skills.craftRecipe), so it refuses only what craftRecipe would:
 * 1. no crafting recipe on this pack (dl16:2090 wooden_pickaxe, dl17:3038 metamorphic_stone), with a hint;
 * 2. an input only the off hand holds: never refused, craftRecipe moves it (#670 L4, dl17:2273); nor anything while a
 *    stack sits in the 2x2 grid or on the cursor (K1 review 1: craftRecipe returns them first);
 * 3. no registry recipe at all and rotn-data's fill not ready: what is missing (dl16:819, dl17:2217), the table's way
 *    too when none is near or held;
 * 4. a table recipe, no table within 16 blocks and none held (dl16:776, 1017): the whole way to a table, said once.
 * "cobblestone" (the rock kinds, cobble.js) is left to its own craft.
 */
export function craftRecipeCanRun(agent, name) {
    const bot = agent?.bot;
    if (!bot || typeof name !== 'string' || isGenericCobble(name)) return null;
    if ((mc.getItemCraftingRecipes(name)?.length ?? 0) === 0) return { code: 'no-recipe', why: noRecipeText(bot, name) };
    // K1 review 1: stacks in the 2x2 grid or on the cursor are not counted here (craftNeeds and recipesFor read items()),
    // and craftRecipe returns them to the inventory first (returnGrid, soak 15 N3): the craft judges.
    if (inv.gridSlotsHeld(bot).length || inv.cursorStack(bot)) return null;
    const needs = craftNeeds(bot, name);
    if (needs && !needs.ready && craftNeeds(bot, name, { offHand: true })?.ready) return null;
    const id = mc.getItemId(name);
    const meta = mc.resolveName(name)?.meta ?? null;
    if (bot.recipesFor(id, meta, 1, null)?.length) return null;
    const noTable = !world.getNearestBlock(bot, 'crafting_table', CRAFT_TABLE_RANGE) && countItem(bot, 'crafting_table') === 0;
    if (!bot.recipesFor(id, meta, 1, true)?.length) {
        if (!needs || needs.ready) return null; // craftByFill or upstream's text: the craft says
        const table = needs.requiresTable && noTable ? ` It is made at a crafting table, and there is none within ${CRAFT_TABLE_RANGE} blocks and none in your inventory: ${tableWay(bot)}` : '';
        return { code: 'missing', why: `${missingText(name, needs)}${table}` }; // #680 review 7: what to get first
    }
    if (!noTable) return null;
    return { code: 'no-table', why: `Crafting ${name} requires a crafting table: there is none within ${CRAFT_TABLE_RANGE} blocks and none in your inventory. ${tableWay(bot)}` };
}

/**
 * The way to a crafting table from what the bot holds (TABLE_CHAIN, read from the table down): each link's needs while
 * the link below it is missing too, and the first link that can be made now with its command. Soak 16: dl16:776 ->
 * 798 -> 819 -> 1017 -> 1530 named one link per failed call.
 */
export function tableWay(bot) {
    const chain = [...TABLE_CHAIN].reverse(); // crafting_table, Crafting Tools, the crude axe
    const parts = [];
    for (let i = 0; i < chain.length; i++) {
        const item = chain[i].item;
        const n = craftNeeds(bot, item);
        if (!n) break;
        if (n.ready) { parts.push(`Make the ${item} now: !craftRecipe("${item}", 1).`); break; }
        parts.push(describeNeeds(item, n));
        const lower = chain[i + 1]?.item;
        if (!lower || countItem(bot, lower) > 0) break;
    }
    return parts.length ? parts.join(' ') : 'Make one: !craftRecipe("crafting_table", 1).';
}

/** Why there is no recipe, and what to do instead (dl16:2090, dl17:3038). */
export function noRecipeText(bot, name) {
    const known = mc.getItemId(name) != null || mc.getBlockId(name) != null;
    const head = known ? `Cannot craft ${name}: it has no crafting recipe on this pack.` : `Cannot craft ${name}: there is no item of that name.`;
    const base = String(name).split(':').pop().replace(/:\d+$/, '');
    if (/(^|_)stone$/.test(base)) {
        const c = cobbleChoices(bot)[0];
        return `${head} For shelter blocks, make cobblestone from your rocks instead: `
            + (c ? `your ${c.rock} rocks make ${c.gives}: !craftRecipe("cobblestone", ${Math.floor(c.have / ROCKS_PER_COBBLE)}) (${ROCKS_PER_COBBLE} rocks each).`
                : `collect rocks with !collectBlocks("pyrotech:rock", 8), then !craftRecipe("cobblestone", 1) (${ROCKS_PER_COBBLE} rocks of one kind each).`);
    }
    if (mc.getBlockId(name) != null) return `${head} It is a block: mine it with !collectBlocks("${name}", 1).`;
    return `${head} !craftable lists what you can make now.`;
}

// ---- Round 17 K2: !attack and !forage ----
// Soak 17: !attack 4 of 5 failed (dl17:1393, 1414 "Could not find any X to attack" right after !searchForEntity listed
// it in sight; dl17:1995 the unreachable one again); !forage 8 of 9 found nothing (dl17:1449 on the same spot 19 s
// later), and none reached Recent failures.

/** !attack's refusal texts, shared with its perform (actions.js), word for word as before. */
export const attackTexts = {
    neverFight: (type, never) => `Not attacking ${type}: it must never be fought (it hits for ${never.damage}${never.health ? ` and has ${never.health} health` : ''}${never.callsForHelp ? ', and others join in' : ''}). Get away from it instead.`,
    tooWeak: (type, food) => `Not hunting ${type}: your food is ${food}, and at ${HUNT_MIN_FOOD} or lower you are too weak to hurt it (weakness). Eat anything you hold, or !forage nearby; food 0 kills you at once on this pack.`,
    noWeapon: (type) => `Not hunting ${type}: you hold no weapon. Forage for food first (!forage); make a weapon (a wooden club from 2 logs, no table: !craftRecipe("spartanweaponry:club_wood", 1)) before you hunt.`,
    provokedOnly: (type) => `Not attacking ${type}: it attacks only when hurt, and it has not hurt you. Leave it alone; if it attacks you, the bot defends itself.`,
    // Soak 20 (j:2110-2112), #702 round 2 (the lead's decision: no bow hint, the bot has no bow command).
    explodes: (type) => `Not attacking ${type}: it explodes when close (soak 20: hurt 9 at 1.2 m). Keep away from it; the bot backs off by itself.`,
    // Soak 20 (S20c-1, plan 5a; j:2628-2634): a hen killed with a full inventory, its meat thrown on the ground. #710 review 7:
    // "its drops" (a wolf, a horse or a parrot drops no meat).
    inventoryFull: (type) => `Not hunting ${type}: your inventory is full (no free slot), so its drops would fall on the ground. !discard something you do not need first, then hunt.`,
    dropsWillFall: (type) => `Warning: your inventory is full (no free slot): the ${type}'s drops will fall on the ground unless you free a slot first.`,
};
/**
 * Soak 20 (S20c-1, plan 5a, the lead's answer): food low (at or below EAT_NOW_AT) or none held: the hunt runs even with a
 * full inventory (dropsWillFall is said); above it the model's hunt is refused (inventoryFull). rotn-data has no mob
 * drops, so a stack with room for the meat is not credited: a free slot is what counts.
 */
export const foodLowForHunt = (bot) => (Number.isFinite(bot?.food) && bot.food <= EAT_NOW_AT) || heldFoodPoints(bot) <= 0;
export const inventoryFull = (bot) => inv.slotCount(bot) > 0 && inv.freeUsableSlot(bot) === null;
/** How far !attack looks (skills.attackNearest and the perform: getNearbyEntities 24). */
export const ATTACK_REACH = 24;

/** Reactions whose mob is not walked to: the "go to it first" hint is never given for them (#702 review 2). */
const KEEP_AWAY = ['avoid', 'keep-distance', 'take-cover'];

/**
 * !attack's canRun: the perform's own early refusals, before anything running is stopped (the never-fight animal,
 * too weak to hunt, no weapon, one that attacks only when hurt; a task giver keeps today's overrides), and:
 * - every one of the type within 24 was given up as unreachable in the last 5 min (dl17:1995): attackNearest's text;
 * - none within 24 but one in sight (64; dl17:1393, 1414): how far, and !searchForEntity first;
 * - none in sight: said, with the animals in sight.
 * #702 review 2: the type-level refusals run on the nearest one within 24, else the nearest in sight, before the
 * distance branches (a bull, an enderman or a creeper beyond 24 got "go to it first"); the hint is never given for a
 * mob to keep away from. Soak 20 (the lead's answer 4): an exploding mob (threats: explodes, the creeper) is refused
 * for the model; a task giver keeps the override.
 * The ownership and herd checks stay in perform (they pick the target).
 */
export function attackCanRun(agent, type, context = null) {
    const bot = agent?.bot;
    if (!bot?.entity?.position || typeof type !== 'string') return null;
    const giver = context?.sender ?? null;
    const near = world.getNearbyEntities(bot, ATTACK_REACH).filter(e => e.name === type);
    const here = bot.entity.position;
    const far = near.length ? null : Object.values(bot.entities ?? {}).filter(e => e && e !== bot.entity && e.name === type && e.position && here.distanceTo(e.position) < ENTITY_SIGHT)
        .sort((a, b) => here.distanceTo(a.position) - here.distanceTo(b.position))[0] ?? null;
    const mob = near[0] ?? far;
    if (!mob) {
        const seen = animalsInSight(bot);
        return { code: 'none', why: `No ${type} in sight (${ENTITY_SIGHT} blocks).${seen.length ? ` Animals in sight: ${seen.join(', ')}.` : ''}` };
    }
    // Type-level: the same for the nearest within 24 and for one farther in sight.
    const t = threatFor(mob);
    const never = t?.provoked ?? null;
    if (never?.fightBack === false && !giver) return { code: 'never-fight', why: attackTexts.neverFight(type, never) };
    if (t?.explodes && !giver) return { code: 'explodes', why: attackTexts.explodes(type) };
    if (isHuntableAnimal(mob) && tooWeakToHunt(bot) && !hurtBy(bot, mob)) return { code: 'too-weak', why: attackTexts.tooWeak(type, bot.food) };
    if (isHuntableAnimal(mob) && !hasWeapon(bot) && !giver) return { code: 'no-weapon', why: attackTexts.noWeapon(type) };
    if (t?.reaction === 'ignore-unless-provoked' && !hurtBy(bot, mob) && !(giver && never?.fightBack === false)) return { code: 'provoked-only', why: attackTexts.provokedOnly(type) };
    // isAnimal, not isHuntableAnimal: the hen at j:2628 (hens are no hunting-reflex target, #422, but !attack kills them).
    // #710 review 1: never for one that hurt the bot (a pecking hen, a biting wolf: fought back, as too-weak and
    // provoked-only allow); review 6: after provoked-only (that refusal first, not a !discard for nothing).
    if (isAnimal(mob) && !giver && !hurtBy(bot, mob) && inventoryFull(bot) && !foodLowForHunt(bot)) return { code: 'inventory-full', why: attackTexts.inventoryFull(type) };
    let known = null;
    try { known = threatOf(mob.name); } catch { known = null; }
    if (near.length) {
        // isUnreachable also drops a memo entry whose time is up (#502 nit 3); canRun changes nothing else (#702 review 4).
        if (near.every(e => isUnreachable(bot, e))) {
            // In the words of the path the perform takes: a hostile mob (attackNearest), else an animal (the perform's own).
            // #702 review 3: an animal that hurt the bot is fought as a hostile one.
            const hostile = mob.type === 'player' || ['fight', ...KEEP_AWAY].includes(known?.reaction) || hurtBy(bot, mob);
            return { code: 'unreachable', why: hostile
                ? `Not attacking ${type}: the ones near could not be reached in the last ${UNREACHABLE.skipMs / 60_000} min. Try another one, another place, or !forage.`
                : `Not attacking ${type}: the ones it could not reach in the last ${UNREACHABLE.skipMs / 60_000} min are left alone. Try another one, another place, or !forage.` };
        }
        return null;
    }
    const d = Math.round(here.distanceTo(far.position));
    if (KEEP_AWAY.includes(t?.reaction) || KEEP_AWAY.includes(known?.reaction)) {
        return { code: 'out-of-reach', why: `The nearest ${type} is ${d} blocks away, and !attack reaches ${ATTACK_REACH}. It is a mob to keep away from (${t?.reaction ?? known?.reaction}): do not go to it.` };
    }
    return { code: 'out-of-reach', why: `The nearest ${type} is ${d} blocks away, and !attack reaches ${ATTACK_REACH}. Go to it first: !searchForEntity("${type}", ${ENTITY_SIGHT}), then !attack.` };
}

/** How long a spot where !forage found nothing is not foraged again by the model (the lead's answer 2: 10 min, the forage radius). */
export const FORAGE_AGAIN = { ms: 10 * 60_000 };

/**
 * !forage's canRun: within the radius of a spot where a forage (the model's, the hunger mode's or the food run's:
 * forageNearby keeps them in bot.rotnForageMisses, the newest also as bot.rotnForageMiss) found nothing in the last
 * FORAGE_AGAIN.ms. The model only: a task giver's !forage runs. Soak 21 S21a (1): any such spot, not only the newest
 * (00:01:40 foraged ~10 blocks from the 23:59:20 miss after a miss 45 blocks off at 00:00:13); the newest one in range
 * is named.
 */
export function forageCanRun(agent, context = null) {
    if (context?.sender) return null;
    const bot = agent?.bot;
    const here = bot?.entity?.position;
    if (!here) return null;
    const now = Date.now();
    const list = Array.isArray(bot?.rotnForageMisses) ? [...bot.rotnForageMisses] : [];
    if (bot?.rotnForageMiss && !list.includes(bot.rotnForageMiss)) list.push(bot.rotnForageMiss);
    const near = list.filter(m => m?.pos && Number.isFinite(m.at) && now - m.at < FORAGE_AGAIN.ms
        && Math.hypot(here.x - m.pos.x, here.y - m.pos.y, here.z - m.pos.z) < (m.radius ?? 24));
    if (!near.length) return null;
    const miss = near.reduce((a, b) => (b.at > a.at ? b : a));
    const age = now - miss.at;
    const radius = miss.radius ?? 24;
    const ago = age < 60_000 ? `${Math.max(1, Math.round(age / 1000))} s ago` : `${Math.round(age / 60_000)} min ago`;
    return { code: 'foraged-here', why: `Not foraging: you foraged within ${radius} blocks of here ${ago} and found nothing ripe; it does not grow back that fast. Go ${radius} or more blocks away first, or hunt (!searchForEntity).` };
}
