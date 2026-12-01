// Building the first-night shelter (skills-rotn D2b): a closed 1x2 space whose walls and roof are
// sturdy (night.js isSturdy: rock of stone's hardness or more, or any cobblestone or stone of the
// pack's ore dictionary; always a full cube). RotN's mobs dig through dirt and wood, so those are
// replaced; dirt is only the fallback when sturdy blocks or a pickaxe are missing (G3 round 6 B).
// The bot builds from inside, so upstream placeBlock (which
// walks away from a target closer than 1.1 blocks) is not used. No light is placed.
//
// The floor is kept when it is a solid block, sturdy or not: replacing it means digging under the
// bot, and a mob would have to come from below. A known limit, named in the log line.
//
// Each site is dry-run first (siteNeeds), in the build order: a cell that has to be dug must not
// have a falling block above it or a liquid next to it outside the shell (#195 review 1), and every
// cell must have a face to be placed against when its turn comes (review 3).

import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { isSturdy, isSoftWall, isWall, isWoodItem, handDiggable, dirtPileRecipes, shelterShell, dumpState, placeableDirt } from './night.js';
import { loadRotnData, PACK_VERSION, registryName, botName, getItem, mobDigging, canMobDig } from '../../../packages/rotn-data/index.js';
import { formatName } from './rotn_names.js';
import { toolLevels, stowCarried, describeCarried } from './rotn_sources.js';
import { cobbleChoices } from './cobble.js';
import { log, breakBlockAt, goToGoal, craftRecipe, equipHighestAttack, withOffHandPickaxe } from './skills.js';
import { logWeapon } from './survival_log.js';
import { eatToHeal } from './food.js';
import { resultCapacity, stackSizeOf } from './craft_room.js';
import { shelterEnemy, shelterTarget, threatFor, attackCooldownMs, attackSent, attackWatched, BLOCKED_REASONS } from './threats.js';
import { isTreePart } from './fall_safety.js';
import { freeUsableSlot } from './inventory_view.js';
import { keepsOffHand } from './hands.js';

const HORIZONTAL = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const SIX = [new Vec3(0, -1, 0), ...HORIZONTAL, new Vec3(0, 1, 0)];
/** How long a placement's block update may come late (P1 measured up to 1158 ms) before a retry. */
export const LATE_UPDATE_MS = 1200;
/**
 * G3 round 9 B (fix d): a digging zombie (Epic Siege Mod) opened the dirt shelter, and the repair
 * began by crafting dirt from piles while the zombie came in. A shelter with dirt walls keeps this
 * many dirt blocks ready (crafted from piles after it closes), so a repair only places.
 */
export const SHELTER_SPARE = { dirt: 4 };
/**
 * A mob standing in a cell to close: hit it from where the bot stands, with its best weapon, while
 * it stays (CX23 soak: the 5-hit cap gave up on the digging zombie, the repair placed nothing and
 * the bot died a second later). Bounded by maxMs, and by noHurtHits hits on a mob whose known health
 * does not go down. Better Combat plan step 2 (#521): bot.attack is awaited, only a swing that went
 * out counts, and unsentMax unsent in a row end it; swingMs null: the held item's attack cooldown
 * (threats.attackCooldownMs; a fixed 600 ms before); a number overrides it (tests). (g), net-forge
 * #541: a hit Better Combat refuses for 'reach' or 'sight' is not an unsent one: it looks again every
 * blockedWaitMs, and after blockedMs of only those it gives up on the cell (the repair goes on).
 */
export const SHELTER_GAP = { maxMs: 30_000, swingMs: null, noHurtHits: 6, unsentMax: 3, blockedWaitMs: 250, blockedMs: 3000 };

/**
 * Real fire or lava: rotn-data's material (G3 round 7 B), so a block whose name only holds "fire"
 * (every iceandfire: block, unfired pottery, a firefly) is no hazard. By name for a block rotn-data
 * does not know.
 */
export const hazardOf = (b) => {
    if (typeof b?.name !== 'string' || !b.name) return null;
    const material = dumpState(b)?.material;
    if (material) return ['fire', 'lava'].includes(material) ? material : null;
    return /(^|[:_])(fire|lava)$/.exec(b.name)?.[2] ?? null;
};
export const isLiquid = (b) => !!b && (/water|lava/.test(b.name ?? '') || dumpState(b)?.liquid === true);
export const isEmpty = (b) => !!b && b.boundingBox === 'empty' && !isLiquid(b) && !hazardOf(b);
const isSolid = (b) => !!b && b.boundingBox === 'block';
/**
 * Soak 11 (B4): a block a placement can be made against. A replaceable one (a snow layer, tall grass,
 * vines) takes the placed block into its own cell instead (1.12 ItemBlock), so it never holds one.
 */
const holds = (b) => isSolid(b) && dumpState(b)?.replaceable !== true;
/** How many of the item's kind (name and metadata) the inventory holds. */
const heldCount = (bot, item) => (item ? (bot.inventory?.items?.() ?? []).filter(i => i.name === item.name && (i.metadata ?? 0) === (item.metadata ?? 0)).reduce((n, i) => n + i.count, 0) : 0);
/**
 * Soak 11 (B5): move the stack to another inventory slot by a window click, so the server confirms or
 * resends the slot's true contents (1.12 answers a click that does not match with the real slot).
 * Returns whether it moved.
 */
export async function resyncStack(bot, item) {
    if (!item || !Number.isInteger(item.slot) || typeof bot.moveSlotItem !== 'function') return false;
    const dest = freeUsableSlot(bot, item.slot); // round 17 V: a free slot 9-44 other than its own
    if (dest === null) return false;
    try { await bot.moveSlotItem(item.slot, dest); return true; } catch { return false; }
}

/** Soak 11 (B2): the bot's own box (0.6 wide, 1.8 high) overlaps the cell: the server refuses a block there. */
export function botBoxIn(bot, cell) {
    const p = bot?.entity?.position;
    if (!p) return false;
    return p.x + 0.3 > cell.x && p.x - 0.3 < cell.x + 1 && p.z + 0.3 > cell.z && p.z - 0.3 < cell.z + 1 && p.y + 1.8 > cell.y && p.y < cell.y + 1;
}
/**
 * The floor of a new site (gate2 B, 00:19:39: the bot was out of its new shelter 10 s after it
 * closed, one block lower): a solid block whose collision reaches its top, so the bot stands at its
 * cell's bottom; full height is told by the shape only (#381 review 3): rotn-data's collision boxes
 * for the state (the pack's own: a slab 0.5, farmland 0.9375, soul sand 0.875, glass 1), else
 * mineflayer's shapes, else a solid block counts as full. And no part of a tree (leaves, a Dynamic
 * Trees branch or trunk shell), which can rot, decay or fall away.
 */
export const firmFloor = (b) => {
    if (!isSolid(b) || isTreePart(b)) return false;
    const st = dumpState(b);
    const boxes = [st?.collision, b.shapes].find(s => Array.isArray(s) && s.length > 0);
    return !boxes || Math.max(...boxes.map(s => s[4])) >= 1;
};
/**
 * Gate2 B: how long the bot may take to come to rest on the site's floor (a jump or a bob in water
 * ends well within it), and how many such refusals in a row a night's build may have before one
 * counts as a try (#381 review 2: they are re-planned at once from where the bot is, uncounted).
 */
export const SETTLE = { maxMs: 1500, stepMs: 50, retries: 3 };
/**
 * The bot is at rest in the site's cell: on the ground, in the cell; for a new site (`strict`) also
 * with its feet on the floor's top. A repair or a hole shelter may have a carpet or a tolerated
 * slab at the feet (#381 review 1: the bot stands at y + 0.0625 or y + 0.5 there), so only the
 * cell counts.
 */
export const onFloorOf = (bot, feet, { strict = true } = {}) => bot.entity?.onGround === true && bot.entity.position.floored().equals(feet)
    && (!strict || bot.entity.position.y - feet.y < 0.05);
/** Where the bot is, exactly, for a log line: "x.xx, y.yy, z.zz (on the ground | in the air)". */
export const exactAt = (bot) => {
    const p = bot.entity?.position;
    if (!p) return 'unknown';
    return `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)} (${bot.entity.onGround ? 'on the ground' : 'in the air'})`;
};
/**
 * A block the bot's body cannot share a cell with: rotn-data's solid material with a collision box
 * (a carpet, a snow layer, a torch or grass are not); mineflayer's bounding box for an unknown block.
 */
const isBodyBlock = (b) => {
    const st = dumpState(b);
    if (st && typeof st.solid === 'boolean') return st.solid && (st.collision?.length ?? 0) > 0;
    return isSolid(b);
};
/**
 * A block that suffocates a player whose eyes are in it: in 1.12 a block whose material blocks
 * movement and that is a full cube (rotn-data's fullCube). Epic Siege Mod's pillar block
 * (contenttweaker:scaffolding) is solid but not a full cube, so it does not.
 */
export const suffocates = (b) => {
    const st = dumpState(b);
    if (st && typeof st.fullCube === 'boolean') return st.fullCube && st.solid !== false;
    return isSolid(b);
};
/**
 * A block that hurts a body in it or against it (#355 review 2): never kept in the bot's space.
 * rotn-data has no contact damage, so these are the pack's names (3.3.4 registry): cactus, magma,
 * thorns, brambles, berry bushes, embers, spikes and barbed or razor wire.
 */
const CONTACT_HURT = /(^|:)(cactus|nether_cactus|barrel_cactus|magma|block_end_magma|thorns|thornstalk|thorn_rose|bramble_plant|cave_bramble|flower_bramble|poison_bramble|berry_bush|ember|spike|damcell_spike|spikes|spikes_on|spikes_toxic|spikes_toxic_on|wall_spikes|wall_spikes_on|dragon_ice_spikes|barbed_wire|barbed_wire_fence|razor_wire)$/;
export const hurtsOnContact = (b) => typeof b?.name === 'string' && CONTACT_HURT.test(b.name);
/** A block that falls when undermined: rotn-data's falls() (#205), else gravel, sand, concrete powder, anvils, the dragon egg. */
export const isFalling = (b) => {
    if (typeof b?.name !== 'string' || !b.name) return false;
    // rotn-data's per-block gravity (#205: BlockFalling and the pack's modded falling blocks).
    let falls = null;
    try { falls = loadRotnData(PACK_VERSION).falls(registryName(b.name)); } catch { falls = null; }
    if (typeof falls === 'boolean') return falls;
    // A block rotn-data does not know: judged by name and material, as before.
    const st = dumpState(b);
    return /sand|gravel|anvil|dragon_egg|concrete_powder/.test(b.name) || ['sand', 'anvil', 'dragon_egg'].includes(st?.material);
};
const key = (p) => `${p.x},${p.y},${p.z}`;
const at = (p) => `${p.x}, ${p.y}, ${p.z}`;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Inventory stacks the shelter may use (sturdy as blocks), cobblestone first, then the biggest. */
export function shelterItems(bot) {
    return bot.inventory.items()
        .filter(i => isSturdy({ name: i.name, metadata: i.metadata ?? 0 }))
        .sort((a, b) => (b.name === 'cobblestone') - (a.name === 'cobblestone') || b.count - a.count);
}

/** Inventory stacks of the fallback block (dirt), the biggest first (G3 round 6 B). */
export function softItems(bot) {
    return bot.inventory.items()
        .filter(i => isSoftWall({ name: i.name, metadata: i.metadata ?? 0 }))
        .sort((a, b) => b.count - a.count);
}

/** Soak 10 (S2): the logs and planks held that make a wall (night.isWoodWall), most first. */
export function woodItems(bot) {
    return bot.inventory.items()
        .filter(i => isWoodItem({ name: i.name, metadata: i.metadata ?? 0 }))
        .sort((a, b) => b.count - a.count);
}

export const countOf = (items) => items.reduce((n, i) => n + i.count, 0);

/** The walls (4 sides x 2, lower first) and the roof of the 1x2 space at feet, in build order. */
function wallsAndRoof(p) {
    const shell = shelterShell(p); // floor, roof, then each side lower and upper
    return [...shell.slice(2).filter((_, i) => i % 2 === 0), ...shell.slice(2).filter((_, i) => i % 2 === 1), shell[1]];
}

/** Where a block can go against a solid neighbour (never the bot's own 1x2 space): the neighbour, or null. */
function supportFor(pos, interior, solidAt) {
    for (const d of SIX) {
        const q = pos.plus(d);
        if (!interior.has(key(q)) && solidAt(q)) return q;
    }
    return null;
}

/** The cell next to the roof to hold it up from, when nothing is next to the roof: on a finished wall. */
function propFor(roof, solidAt, emptyAt) {
    return HORIZONTAL.map(d => roof.plus(d)).find(q => solidAt(q.offset(0, -1, 0)) && emptyAt(q)) ?? null;
}

/**
 * Why a site cannot be used at all, or null: `{pos, block, why, kind, text}`, text naming the block
 * and where it is; kind: 'hazard' (fire or lava), 'drown', 'body' (a solid block in the bot's two
 * cells, with `suffocates`: it is at head height and suffocates, and `hurts`: it hurts on contact),
 * 'unloaded' or 'site' (a new site's
 * floor or space). A new site needs a firm floor (firmFloor), a free 1x2 space and no fire or lava in its walls
 * and roof. `occupied` (the shelter the bot is in, G3 round 7 B): only real fire or lava there, a
 * solid block in the bot's two cells, or a liquid at head height (drowning, #296 review 1) counts;
 * a torch, a carpet, a snow layer, grass or water at its feet does not, nor the floor (when it goes,
 * the bot falls and is no longer in the shelter).
 * `tolerateBody` (G3 gate B: the bot stays with a pillar block it could not keep out): a solid block
 * in the bot's two cells that neither suffocates it nor hurts on contact (#355 review 2) does not count.
 * Dropped items are entities, never blocks, so they never count.
 */
export function siteProblem(bot, feet, { occupied = false, tolerateBody = false } = {}) {
    const p = new Vec3(Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z));
    const found = (pos, b, why, kind) => ({ pos, block: b?.name ?? 'unloaded', why, kind, text: `${b?.name ?? 'an unloaded block'} at ${at(pos)} (${why})` });
    const floor = p.offset(0, -1, 0);
    if (!occupied && !firmFloor(bot.blockAt(floor))) return found(floor, bot.blockAt(floor), 'the floor is not a solid full block, or is part of a tree', 'site');
    for (const q of [p, p.offset(0, 1, 0)]) {
        const b = bot.blockAt(q);
        if (!b) return found(q, b, 'not loaded', 'unloaded');
        const hazard = hazardOf(b);
        if (hazard) return found(q, b, `${hazard} in the 1x2 space`, 'hazard');
        // #296 review 1: any liquid at head height drowns the bot (water at its feet does not).
        if (occupied && q.y > p.y && isLiquid(b)) return found(q, b, 'a liquid at head height: the bot would drown', 'drown');
        if (!occupied && !isEmpty(b)) return found(q, b, 'the 1x2 space is not free', 'site');
        if (occupied && isBodyBlock(b)) {
            const chokes = q.y > p.y && suffocates(b);
            const hurts = hurtsOnContact(b);
            if (tolerateBody && !chokes && !hurts) continue;
            // Soak 12 (A4): fullCube false (Epic Siege Mod's scaffolding): solid, never suffocating; the
            // night routine keeps such a block while a mob may stand on it (night_routine.keepShelter).
            return { ...found(q, b, 'a solid block in the 1x2 space', 'body'), suffocates: chokes, hurts, fullCube: suffocates(b) };
        }
    }
    for (const q of wallsAndRoof(p)) {
        const b = bot.blockAt(q);
        if (!b) return found(q, b, 'not loaded', 'unloaded');
        const hazard = hazardOf(b);
        if (hazard) return found(q, b, `${hazard} in the walls or roof`, 'hazard');
        // Soak 21 S21a (2; driver.log 1718-1731, 23:30:24-37): a new site whose walls or roof hold a tree part (a Dynamic
        // Trees trunk shell, branch or leaves) is no site, as firmFloor for the floor: the build broke the two trunk shells
        // at -102, 68/69, -30 (breaking a shell passes the break to the thick trunk: the tree is felled, rotn-data #332), they
        // stayed until the server cleared them, and try 1 failed with both cells open. Not for the shelter the bot is in
        // (occupied: a repair keeps what it has).
        if (!occupied && isTreePart(b)) return found(q, b, 'part of a tree in the walls or roof: breaking it fells the tree', 'tree');
    }
    return null;
}

/**
 * Dry run of a shelter at feet, in the build order: the cells to fill, the blocks that takes (a
 * roof prop included), the cells that would have no face to be placed against (`unsupported`), and
 * why digging would be unsafe (`unsafe`: a falling block above or a liquid next to a cell to dig).
 * null when the site cannot be used at all (siteProblem says why): the floor is not a solid full block (or is a tree part), the 1x2
 * space is not free, a shell cell is lava or fire, or a block is not loaded. `occupied`: the
 * shelter the bot is in (siteProblem); tolerateBody: see siteProblem.
 */
export function siteNeeds(bot, feet, { accept = isSturdy, occupied = false, tolerateBody = false } = {}) {
    const p = new Vec3(Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z));
    if (siteProblem(bot, p, { occupied, tolerateBody })) return null;
    const order = wallsAndRoof(p);

    const interior = new Set([key(p), key(p.offset(0, 1, 0))]);
    const shell = new Set(order.map(key));
    const sim = new Map(); // key -> 'solid' | 'empty', the cells the build changes
    const solidAt = (q) => (sim.has(key(q)) ? sim.get(key(q)) === 'solid' : holds(bot.blockAt(q)));
    const emptyAt = (q) => (sim.has(key(q)) ? sim.get(key(q)) === 'empty' : isEmpty(bot.blockAt(q)));
    const todo = [], unsupported = [];
    let blocks = 0, unsafe = null, unsafeKind = null;
    for (const pos of order) {
        const b = bot.blockAt(pos);
        if (accept(b)) continue;
        todo.push(pos);
        if (!isEmpty(b) && !isLiquid(b)) { // dug first
            const above = bot.blockAt(pos.offset(0, 1, 0));
            if (!unsafe && isFalling(above)) {
                unsafe = `${above.name} above ${at(pos)} would fall in`;
                unsafeKind = 'would fall in';
            }
            const wet = SIX.map(d => pos.plus(d)).find(q => !interior.has(key(q)) && !shell.has(key(q)) && isLiquid(bot.blockAt(q)));
            if (!unsafe && wet) { unsafe = `${bot.blockAt(wet).name} next to ${at(pos)} would flow in`; unsafeKind = 'would flow in'; }
            sim.set(key(pos), 'empty');
        }
        if (!supportFor(pos, interior, solidAt) && pos.equals(p.offset(0, 2, 0))) {
            const prop = propFor(pos, solidAt, emptyAt);
            if (prop) { sim.set(key(prop), 'solid'); blocks++; }
        }
        if (supportFor(pos, interior, solidAt)) sim.set(key(pos), 'solid');
        else unsupported.push(pos);
        blocks++;
    }
    // A side the bot can dig out of by hand (both cells filled with dirt or already hand-diggable):
    // what a shelter built without a pickaxe needs (G3 round 6 B).
    const filled = new Set(todo.map(key));
    const byHand = (q) => filled.has(key(q)) || handDiggable(bot.blockAt(q));
    const handExit = HORIZONTAL.some(d => byHand(p.plus(d)) && byHand(p.plus(d).offset(0, 1, 0)));
    return { feet: p, todo, blocks, unsupported, unsafe, unsafeKind, handExit };
}

/**
 * Soak 8 (night 2, 00:02:31): every site near the bot was refused, and the line said only "no
 * place". What refused a site, in a few words (the refusals are counted by chooseSite).
 */
export function siteRefusal(bot, feet, need, { handExit = false } = {}) {
    if (!need) {
        // Water in the 1x2 space first: siteProblem looks at the floor first, and in a river that is water too.
        const p = new Vec3(Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z));
        if ([p, p.offset(0, 1, 0)].some(q => isLiquid(bot.blockAt(q)) && !hazardOf(bot.blockAt(q)))) return 'water in the space';
        const problem = siteProblem(bot, feet);
        if (!problem) return 'no site';
        if (problem.kind === 'hazard') return 'fire or lava';
        if (problem.kind === 'unloaded') return 'not loaded';
        if (problem.kind === 'tree') return 'a tree part in the walls';
        if (problem.pos.y < Math.floor(feet.y)) return 'no firm floor';
        return isLiquid(bot.blockAt(problem.pos)) ? `${/lava/.test(problem.block) ? 'lava' : 'water'} in the space` : 'space not free';
    }
    if (need.unsafe) return need.unsafeKind ?? 'unsafe digging';
    if (need.unsupported.length > 0) return 'nothing to place against';
    if (handExit && !need.handExit) return 'no side to dig out by hand';
    return null;
}

/** "water in the space 61, would flow in 40, would fall in 12": the refusals, most first (ties by name), at most `top`. */
export function tallyText(tally, top = 3) {
    return [...(tally ?? new Map())].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, top).map(([why, n]) => `${why} ${n}`).join(', ');
}

/** Where the bot is and what it is in or on: "at -88, 59, -123, feet in water" (soak 8: it was in a river). */
export function standsIn(bot) {
    const pos = bot?.entity?.position;
    if (!pos) return 'at an unknown place';
    const p = pos.floored();
    const name = (q) => bot.blockAt(q)?.name ?? 'an unloaded block';
    const feetB = bot.blockAt(p), headB = bot.blockAt(p.offset(0, 1, 0));
    const what = isLiquid(headB) ? `head in ${name(p.offset(0, 1, 0))}` : isLiquid(feetB) ? `feet in ${name(p)}` : `on ${name(p.offset(0, -1, 0))}`;
    return `at ${at(p)}, ${what}`;
}

/**
 * The site within `radius` (and 2 up or down) that needs the fewest blocks, then the nearest. Only
 * sites where digging is safe and every cell has a support face count (#195 review 1 and 3).
 */
/**
 * Soak 12 (#593 review 7): the dirt a dirt shelter here needs (buildShelter's dirt fallback: the site
 * chooseSite picks with dirt walls and a way out by hand, its .blocks), or null when no such site.
 */
export function dirtShelterNeed(bot, radius = 4) {
    try { return chooseSite(bot, radius, { accept: isWall, handExit: true })?.blocks ?? null; } catch { return null; }
}

export function chooseSite(bot, radius = 4, { accept = isSturdy, handExit = false, tally = null, avoid = null } = {}) {
    const base = bot.entity.position.floored();
    let best = null;
    for (let dy = -2; dy <= 2; dy++)
        for (let dx = -radius; dx <= radius; dx++)
            for (let dz = -radius; dz <= radius; dz++) {
                const feet = base.offset(dx, dy, dz);
                const need = siteNeeds(bot, feet, { accept });
                // Soak 11 (B3): never a site that needs a cell whose block did not stay this night.
                if (need && avoid?.size && [feet, feet.offset(0, 1, 0), ...need.todo].some(c => avoid.has(key(c)))) {
                    if (tally) tally.set('a cell failed here before', (tally.get('a cell failed here before') ?? 0) + 1);
                    continue;
                }
                if (!need || need.unsafe || need.unsupported.length > 0 || (handExit && !need.handExit)) {
                    // Soak 8: tally: what refused each site (siteRefusal), for the line.
                    if (tally) { const why = siteRefusal(bot, feet, need, { handExit }); tally.set(why, (tally.get(why) ?? 0) + 1); }
                    continue;
                }
                const score = need.blocks * 4 + Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
                if (!best || score < best.score) best = { ...need, score };
            }
    return best;
}

/**
 * The pickaxe level needed to dig back out: the highest harvest level of the blocks the walls will
 * be made of (the bot's sturdy items and the rock already in the shell). 0 for cobblestone and stone.
 */
function exitLevel(bot, feet) {
    const blocks = [...shelterItems(bot).map(i => ({ name: i.name, metadata: i.metadata ?? 0 })),
        ...wallsAndRoof(feet).map(q => bot.blockAt(q)).filter(isSturdy)];
    return Math.max(0, ...blocks.map(b => dumpState(b)?.harvestLevel).filter(Number.isInteger));
}

/** Walk (sneaking) to the middle of the cell, so a wall placed next to the bot does not hit it. */
export function centerIn(bot, p, { timeoutMs = 2000 } = {}) {
    return stepTo(bot, p.offset(0.5, 0, 0.5), { timeoutMs });
}

/** Walk (sneaking) to a point (x and z; within tolerance) in or next to the bot's cell. Returns whether it got there. */
export async function stepTo(bot, c, { tolerance = 0.15, timeoutMs = 2000 } = {}) {
    const off = () => Math.hypot(bot.entity.position.x - c.x, bot.entity.position.z - c.z);
    if (off() <= tolerance) return true;
    try {
        bot.setControlState('sneak', true);
        for (let waited = 0; off() > tolerance && waited < timeoutMs; waited += 50) {
            await bot.lookAt(new Vec3(c.x, bot.entity.position.y + 1.62, c.z), true);
            bot.setControlState('forward', true);
            await sleep(50);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
    return off() <= tolerance;
}

/**
 * Soak 5 / rotn-data #496: the Ice and Fire troll hits by distance alone (feet to feet, below its
 * reach 2, no line of sight): through a 1-block wall when the bot stands against it (1.9 apart),
 * not with the bot in the middle of its cell (2.1). PR 5, the lead's decision: in the shelter, with
 * a mob that hits through walls within its reach + slack, the bot stands on the side of its cell
 * away from it (near/far: the 0.3-0.7 band its 0.6 width allows; 2.3 then), on each axis; with such
 * mobs on opposite sides of an axis, in the middle of it. A troll in an open diagonal corner still
 * reaches the bot (1.56 from the middle): only the burrow (burrowPlan) gets the bot away from that.
 */
export const WALL_HITTERS = { slack: 1.5, near: 0.3, far: 0.7, tolerance: 0.1, everyMs: 1000, moveMs: 1000 };

/** The mobs that hit through walls (rotn-data melee.hitsThroughWalls) within their reach + slack of the bot, nearest first. */
export function wallHitters(bot) {
    const here = bot?.entity?.position;
    if (!here) return [];
    return Object.values(bot.entities ?? {})
        .filter(e => e && e !== bot.entity && e.position)
        .map(e => ({ e, m: threatFor(e)?.melee, d: e.position.distanceTo(here) }))
        .filter(x => x.m?.hitsThroughWalls && x.d <= (x.m.reach ?? 2) + WALL_HITTERS.slack)
        .sort((a, b) => a.d - b.d)
        .map(x => x.e);
}

/** Where in its cell the bot stands away from these mobs (x, z; the feet's y). */
export function farSpot(bot, mobs) {
    const here = bot.entity.position, cell = here.floored();
    const axis = (a) => {
        const sides = new Set(mobs.map(e => e.position[a] - (cell[a] + 0.5)).filter(d => Math.abs(d) >= 0.5).map(Math.sign));
        if (sides.size !== 1) return cell[a] + 0.5;
        return cell[a] + (sides.has(1) ? WALL_HITTERS.near : WALL_HITTERS.far);
    };
    return new Vec3(axis('x'), here.y, axis('z'));
}

/** Entity types that block a placement: mobs and players (mineflayer's 1.12 'mob', and the newer names). */
const BODY_TYPES = ['player', 'mob', 'hostile', 'animal', 'passive', 'ambient', 'water_creature'];

/**
 * A mob or player (not the bot) standing in the cell, which a block cannot be placed into.
 * Dropped items, XP orbs and arrows do not count (#204 re-review 2).
 */
/** Soak 5: entities (not the bot) whose box overlaps the cell (width from entity.width, else 0.6). */
export function overlapping(bot, cell) {
    return Object.values(bot.entities ?? {}).filter(e => {
        // #502 nit 2: bodies only (as mobIn's BODY_TYPES): never an item, an XP orb or an arrow.
        if (!e || e === bot.entity || !e.position || !BODY_TYPES.includes(e.type)) return false;
        const w = (e.width ?? 0.6) / 2, h = e.height ?? 1.8;
        return e.position.x + w > cell.x && e.position.x - w < cell.x + 1 && e.position.z + w > cell.z && e.position.z - w < cell.z + 1
            && e.position.y + h > cell.y && e.position.y < cell.y + 1;
    });
}

/** Soak 11 (G): a hostile body in the shelter's two cells (feet and head), or null. */
export function mobInside(bot, feet) {
    if (!feet) return null;
    return [feet, feet.offset(0, 1, 0)].flatMap(c => overlapping(bot, c)).find(e => shelterEnemy(e)) ?? null;
}

export function mobIn(bot, cell) {
    return Object.values(bot.entities ?? {}).find(e => e && e !== bot.entity && e.position && BODY_TYPES.includes(e.type)
        && Math.floor(e.position.x) === cell.x && Math.floor(e.position.z) === cell.z
        && e.position.y > cell.y - (e.height ?? 1.8) && e.position.y < cell.y + 1) ?? null;
}

/**
 * One placement at target against a solid neighbour outside the 1x2 space. mode.items(bot): the
 * stacks to place, best first; mode.accept(block): what counts as a wall.
 */
/** Soak 16 night 3: a refused cell's other faces: after waitMs, up to `faces` of them. */
export const FACE_RETRY = { waitMs: 1000, faces: 3 };

async function placeOnce(bot, target, interior, mode, why = () => {}, note = null, exclude = null) {
    const item = mode.items(bot)[0];
    if (!item) { mode.outOfBlocks = true; why('no block left to place'); return false; } // #586 nit 3: a flag, not the text
    const mob = mobIn(bot, target);
    if (mob) {
        // #204 nit: say why the cell stays open, instead of a placement that fails without a word.
        log(bot, `Cannot close ${at(target)}: ${mob.name ?? mob.displayName ?? 'a mob'} stands in it.`);
        why(`a ${mob.name ?? mob.displayName ?? 'mob'} stands in it`);
        return false;
    }
    // Soak 16 night 3: exclude: faces the server already refused for this cell (another face is tried).
    const refPos = supportFor(target, interior, (q) => holds(bot.blockAt(q)) && !exclude?.has(key(q)));
    if (!refPos) { why('nothing to place a block against'); return false; }
    const ref = bot.blockAt(refPos);
    const face = target.minus(refPos);
    if (note) Object.assign(note, { ref: ref?.name ?? 'unknown', at: refPos, face });
    try {
        await bot.equip(item, 'hand');
        await bot.lookAt(ref.position.offset(0.5, 0.5, 0.5).plus(face.scaled(0.5)), true);
        if (note) note.sent = (note.sent ?? 0) + 1; // #706 review 3: a place that went out (fillCell's stop rule)
        await bot.placeBlock(ref, face);
    } catch {
        // mineflayer can throw although the block was placed (a late or missed update): look.
    }
    return mode.accept(bot.blockAt(target));
}

/**
 * G3 round 9 B (fix d): a hostile mob standing in a cell to close is hit from where the bot stands,
 * at most SHELTER_GAP.hits times, until it is out of the cell. No walk. Never a player, and never a
 * mob rotn-data says to leave alone (#333 review: a wolf or a bear, a tool-free digger, would only
 * be angered; an enderman is never looked at), and (soak 5) only a melee mob, never a troll, a
 * creeper or a skeleton: threats.shelterTarget. Returns the number of hits.
 */
async function hitOutOf(bot, cell) {
    let hits = 0, unsent = 0, blockedSince = null;
    const start = Date.now(), fight = {};
    const same = { id: null, health: null, hits: 0 };
    const healthOf = (e) => (Number.isFinite(e?.health) ? e.health : Number.isFinite(e?.metadata?.[7]) ? e.metadata[7] : null);
    for (let mob = mobIn(bot, cell); mob && shelterTarget(mob); mob = mobIn(bot, cell)) {
        if (bot.interrupt_code || typeof bot.attack !== 'function') break;
        if (Date.now() - start >= SHELTER_GAP.maxMs) break;
        const health = healthOf(mob);
        if (same.id !== mob.id || health === null || health !== same.health) Object.assign(same, { id: mob.id, health, hits: 0 });
        else if (same.hits >= SHELTER_GAP.noHurtHits) break; // it does not get hurt: no use
        try { await equipHighestAttack(bot, fight); } catch { /* fights on with what is in hand */ }
        if (hits === 0) logWeapon(bot, 'cell'); // soak 7 (c)
        await bot.lookAt(mob.position.offset(0, (mob.height ?? 1.8) * 0.8, 0), true);
        // #521: only a swing that went out counts (noHurtHits); unsentMax unsent in a row ends it.
        // #532 re-review nit 3: cancelled while it waits on an interrupt or past maxMs (#536); the
        // check below stays as the backstop (a swing that resolves after either is not counted).
        const r = await attackWatched(bot, mob, () => (bot.interrupt_code ? 'interrupted' : Date.now() - start >= SHELTER_GAP.maxMs ? 'maxMs' : null));
        if (bot.interrupt_code || Date.now() - start >= SHELTER_GAP.maxMs) break;
        if (!attackSent(r) && BLOCKED_REASONS[r?.reason]) {
            // (g): in the cell but past Better Combat's reach or out of sight: wait and look again.
            blockedSince ??= Date.now();
            if (Date.now() - blockedSince >= SHELTER_GAP.blockedMs) {
                log(bot, `Cannot hit the ${mob.name ?? 'mob'} in ${cell.x}, ${cell.y}, ${cell.z}: ${BLOCKED_REASONS[r.reason]} for ${SHELTER_GAP.blockedMs / 1000} s.`);
                break;
            }
            await sleep(SHELTER_GAP.blockedWaitMs);
            continue;
        }
        if (!attackSent(r)) {
            if (r?.reason === 'ended' || ++unsent >= SHELTER_GAP.unsentMax) break;
            continue;
        }
        unsent = 0;
        blockedSince = null;
        hits++;
        same.hits++;
        await sleep(SHELTER_GAP.swingMs ?? attackCooldownMs(bot));
    }
    return hits;
}

/**
 * Make one cell a wall: place, and when the block is not there, wait for a late update, look
 * again and try once more (#195 review 4). A mob in the cell is hit out of it first (round 9 B).
 */
export async function fillCell(bot, target, interior, mode, reasons = null) {
    // CX23 soak: why a cell stays open, for the journal (the repair said only "placed 0").
    let hits = 0;
    const why = (text) => { if (reasons) reasons.set(key(target), hits ? `${text} (hit ${hits} times)` : text); };
    if (!mode.accept(bot.blockAt(target)) && mobIn(bot, target)) hits = await hitOutOf(bot, target);
    if (reasons) reasons.fought = (reasons.fought ?? 0) + hits;
    const note = {};
    const sentBy = []; // #706 review 3: whether each of the two tries sent its place
    for (let attempt = 0; attempt < 2; attempt++) {
        if (mode.accept(bot.blockAt(target))) return true;
        // Soak 11 (A1): stopped between the placements of a cell too.
        const stop = mode.abort?.() ?? null;
        if (stop) { if (reasons) reasons.aborted = stop; why(`stopped: ${stop}`); return false; }
        // Soak 11 (B2): never into the bot's own box (the server refuses it): wait for it to settle out
        // of the cell (SETTLE.maxMs), else say so and leave the cell.
        for (let waited = 0; botBoxIn(bot, target) && waited < SETTLE.maxMs && !bot.interrupt_code; waited += 100) await sleep(100); // #586 nit 5
        // #586 re-review nit 1: a stop ends the wait but does not mark the cell stuck (a stuck cell rules
        // the site out for the night).
        if (bot.interrupt_code) { if (reasons) reasons.stopped = true; why('stopped'); return false; }
        if (botBoxIn(bot, target)) {
            if (reasons) (reasons.stuck ??= new Set()).add(key(target));
            why(`the bot's own body is in it (at ${exactAt(bot)}${isLiquid(bot.blockAt(bot.entity.position.floored())) ? ', in water' : ''})`);
            return false;
        }
        if (!isEmpty(bot.blockAt(target)) && !isLiquid(bot.blockAt(target))) { why(`${bot.blockAt(target)?.name ?? 'something'} is in it`); return false; }
        const before = heldCount(bot, mode.items(bot)[0]);
        const sent0 = note.sent ?? 0;
        if (await placeOnce(bot, target, interior, mode, why, note)) return true;
        sentBy[attempt] = (note.sent ?? 0) > sent0;
        await sleep(LATE_UPDATE_MS);
        if (mode.accept(bot.blockAt(target))) return true;
        // Soak 11 (B5): the block did not stay and the stack held did not shrink: the server did not
        // place from it (the main-hand stack Corpse Complex kept through a death was out of step
        // with the server's at -95, 68, -134 and -48, 80, -140). A window click makes the server send
        // the slot's true contents; then one more try. Soak 20 (S20a, net-forge's check): most likely not the stack but the
        // held slot (after a death the server holds hotbar slot 0 and says nothing; Corpse Complex keeps the main hand at
        // its old index), which this click does not fix: net-forge's patches/mineflayer sends the slot on the respawn.
        note.held = { name: bot.heldItem?.name ?? 'nothing', slot: bot.heldItem?.slot ?? null, before, after: heldCount(bot, bot.heldItem) };
        if (attempt === 0 && before > 0 && note.held.after >= before && await resyncStack(bot, bot.heldItem)) note.resynced = true;
    }
    // Soak 16 night 3: the roof at -7, 67, 30 was refused twice against the same dirt face (no entity over it, the
    // stack not used). After FACE_RETRY.waitMs (the server's view of the bot settles after a dig and a drop), each
    // other face with a solid block, up to FACE_RETRY.faces.
    if (mode.faceRetryCell === key(target) && !mode.accept(bot.blockAt(target)) && note.at && !bot.interrupt_code && !mode.abort?.()) {
        const tried = new Set([key(note.at)]);
        await sleep(FACE_RETRY.waitMs);
        for (let k = 0; k < FACE_RETRY.faces && !bot.interrupt_code; k++) {
            if (mode.accept(bot.blockAt(target))) return true;
            if (botBoxIn(bot, target) || mobIn(bot, target)) break;
            const other = {};
            if (await placeOnce(bot, target, interior, mode, () => {}, other, tried)) { note.faces = [...tried].length; return true; }
            if (!other.at) break; // no other face
            tried.add(key(other.at));
            await sleep(LATE_UPDATE_MS);
            if (mode.accept(bot.blockAt(target))) return true;
        }
        note.faces = tried.size;
    }
    // Soak 20 (S20a, the lead's answers 2-3): both tries placed nothing, the held stack unchanged after the resync, no
    // body over the cell, and nothing placed yet in this build: the server is not placing from the held stack (after the
    // 01:47:34 death its main hand was another hotbar slot; every cell of the dirt shelter and the hole failed so, and the
    // sites were left as ones whose block does not stay). The build ends (reasons.serverRefused), and the cell is not one
    // whose block does not stay (reasons.stuck). The held slot after a death is net-forge's (patches/mineflayer: the
    // slot sent again on the respawn packet); nothing more is tried here.
    serverRefuses(bot, target, mode, note, reasons, sentBy);
    // Soak 5: say what is there now and any body over the cell (a troll's wide box stops a placement).
    if (reasons && !reasons.has(key(target))) {
        const now = bot.blockAt(target)?.name ?? 'unknown';
        const over = overlapping(bot, target).map(e => e.name ?? e.type ?? 'entity');
        // Soak 11 (B1): what it was placed against, and where the bot was (on the ground, in water, its own box).
        const face = note.face ? `against ${note.ref} at ${at(note.at)} (face ${note.face.x}, ${note.face.y}, ${note.face.z})` : 'no face used';
        const feetBlock = bot.blockAt?.(bot.entity.position.floored());
        const where = `the bot at ${exactAt(bot)}${isLiquid(feetBlock) ? ', in water' : ''}${botBoxIn(bot, target) ? ', its own box in the cell' : ''}`;
        const h = note.held;
        const held = h ? `; held ${h.name} in slot ${h.slot ?? '?'}: ${h.before} before, ${h.after} after${note.resynced ? ' (the slot was resynced between the tries)' : ''}` : '';
        // Soak 20 (S20a): the stack, not the cell; #706 review 1 (the lead): the hole's roof cell stays stuck, so #652's
        // one-deeper try still runs.
        if (!reasons.serverRefused || mode.faceRetryCell === key(target)) (reasons.stuck ??= new Set()).add(key(target));
        // Soak 16 night 3: the other faces tried, and the living entities within 2 blocks of the cell (not over it), at the
        // end of the line, for the evidence.
        const overSet = new Set(overlapping(bot, target));
        const near2 = Object.values(bot.entities ?? {}).filter(e => e && e !== bot.entity && e.position && !overSet.has(e)
            && !/experience_orb|arrow|(^|:)item$/.test(e.name ?? e.type ?? '') && e.type !== 'object'
            && e.position.distanceTo(target.offset(0.5, 0.5, 0.5)) <= 2)
            .map(e => `${e.name ?? e.type ?? 'entity'} at ${e.position.x.toFixed(2)}, ${e.position.y.toFixed(2)}, ${e.position.z.toFixed(2)}`);
        const more = `${note.faces > 1 ? `; then ${note.faces - 1} other face${note.faces > 2 ? 's' : ''} tried` : ''}${near2.length ? `; near it: ${near2.join(', ')}` : ''}`;
        const refused = reasons.serverRefused ? `; ${reasons.serverRefused}` : '';
        why(`the block did not stay (placed twice; now ${now}${over.length ? `; ${over.join(', ')} over the cell` : ''}; ${face}; ${where}${held}${more}${refused})`);
    }
    return false;
}

/**
 * Soak 20 (S20a): fillCell's check after both tries failed: sets reasons.serverRefused when neither try used the held
 * stack although both sent their place and the slot was resynced between them, and the cell is still empty (or liquid).
 * Only in a new build (#706 review 1, the lead: reasons.stopRule, not a repair: a repair's one refused cell would end it
 * at every check all night) that placed nothing yet (reasons.placedSoFar 0: a stack the server placed from in this build
 * is not refused); fillCell's other callers keep their own retries. Never with a body over the cell or the bot's own box
 * in it. One "[shelter]" line.
 */
function serverRefuses(bot, target, mode, note, reasons, sentBy = []) {
    const h = note.held;
    if (!reasons?.stopRule || reasons.serverRefused || !note.resynced || !h || !(h.before > 0) || h.after < h.before) return false;
    if (!Number.isInteger(reasons.placedSoFar) || reasons.placedSoFar > 0) return false;
    if (!sentBy[0] || !sentBy[1]) return false; // #706 review 3: both tries reached placeBlock (a support dug between them: no)
    // #706 round 2 nit 2: the hole roof's face retries (after both tries) used the stack: not unchanged.
    if (heldCount(bot, bot.heldItem ?? mode.items(bot)[0]) < h.before) return false;
    const b = bot.blockAt(target);
    if (!(isEmpty(b) || isLiquid(b))) return false; // #706 review 4: gravel, sand or scaffolding came into it: not this
    if (overlapping(bot, target).length || botBoxIn(bot, target) || bot.interrupt_code) return false;
    reasons.serverRefused = `the server placed nothing from the ${h.name} in slot ${h.slot ?? '?'} (the count unchanged on both tries, the slot resynced between them)`;
    console.log(`[shelter] ${reasons.serverRefused}: not placing more from it in this build`);
    return true;
}

/**
 * Break a block in the bot's own 1x2 space from inside the shelter (G3 gate B: a pillaring zombie's
 * scaffolding at the head). Never when a liquid is next to the cell or a falling block is above it
 * (it would come in). Returns whether the block was broken.
 */
export async function clearSpace(bot, pos) {
    const p = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const b = bot.blockAt(p);
    if (!b || isEmpty(b)) return !!b;
    const wet = SIX.map(d => p.plus(d)).find(q => isLiquid(bot.blockAt(q)));
    const above = bot.blockAt(p.offset(0, 1, 0));
    if (wet || isFalling(above)) {
        log(bot, `Not breaking ${b.name} at ${at(p)}: ${wet ? `${bot.blockAt(wet).name} next to it would flow in` : `${above.name} above it would fall in`}.`);
        return false;
    }
    try {
        return await breakBlockAt(bot, p.x, p.y, p.z);
    } catch (err) {
        log(bot, `Could not break ${b.name} at ${at(p)}: ${err?.message ?? err}.`);
        return false;
    }
}

/** The refusal for a plan that cannot be built, or null. tally: chooseSite's refusals (soak 8), said after "no place". */
function planProblem(plan, site, radius, handExit, bot = null, tally = null) {
    if (!plan)
        return site ? `Cannot repair the shelter at ${at(site.floored())}: ${siteProblem(bot, site, { occupied: true })?.text ?? 'the space is not usable'}.`
            : `Found no place for a shelter within ${radius} blocks (needs a solid floor, a free 1x2 space, safe digging and a face for every block${handExit ? ', and a side you can dig out by hand' : ''}).`
                + (tally?.size ? ` Refused: ${tallyText(tally)}; ${standsIn(bot)}.` : '');
    if (plan.unsafe) return `Cannot build the shelter at ${at(plan.feet)}: ${plan.unsafe}.`;
    // chooseSite never returns such a site; a site the caller names is checked too (#195 nit).
    if (plan.unsupported.length > 0)
        return `Cannot build the shelter at ${at(plan.feet)}: nothing to place a block against at ${plan.unsupported.map(at).join('; ')}.`;
    if (handExit && !plan.handExit) return `Cannot build the shelter at ${at(plan.feet)}: no side of it could be dug out by hand.`;
    return null;
}

/**
 * Craft more shelter blocks from what the bot holds, before giving up (G3 round 6 B: 44 rocks and
 * 32 dirt piles were held at dusk): cobblestone from rocks (each rock kind makes its own), dirt
 * from dirt piles. The caller counts again afterwards.
 */
export async function craftMore(bot, what, short, craft, { spare = false, why = null, latch = null } = {}) {
    if (short <= 0) return;
    try {
        if (what === 'cobblestone' && cobbleChoices(bot).length > 0) {
            log(bot, `The shelter needs ${short} more sturdy blocks: making cobblestone from your rocks.`);
            await craft(bot, 'cobblestone', short);
        } else if (what === 'dirt') {
            // Each kind of pile by its own recipe (#284 nit): BWM's dirt pile makes minecraft:dirt,
            // the loamy, sandy and silty piles make Biomes O' Plenty dirt (rotn-data).
            let left = short;
            for (const r of dirtPileRecipes()) {
                const piles = countOf(bot.inventory.items().filter(i => registryName(i.name) === r.name && (i.metadata ?? 0) === r.meta));
                const n = Math.min(left, Math.floor(piles / r.per));
                if (n <= 0) continue;
                const gives = formatName(botName(r.gives.name), r.gives.meta ?? 0);
                // #696 review 2: a kind refused for want of room is not crafted (or said) again in this build while the
                // inventory stays full (latch: the build's own, buildShelter); a slot freed meanwhile lets it try again.
                // #696 round 2 review 4: on the capacity for its dirt (not "the inventory is full": a stack of it with room counts).
                if (latch?.has(gives) && resultCapacity(bot, gives, stackSizeOf(bot, gives)) < 1) continue;
                log(bot, `${why ?? (spare ? `Keeping ${left} dirt for repairs` : `The shelter needs ${left} more blocks`)}: making ${n} ${gives} from your ${botName(r.name)} (${r.per} each).`);
                const failSeen = bot.rotnFail;
                const ok = await craft(bot, gives, n);
                // Soak 19 (B, 15:28:24-25, 15:28:41-42, 15:42:08-09: 13 dirt thrown): craftRecipe now refuses a craft whose
                // result would be thrown (no-room); said in the journal. #696 review 3: the next pile kind is still tried (its
                // dirt, Biomes O' Plenty's, may have a stack with room).
                if (!ok && bot.rotnFail && bot.rotnFail !== failSeen && bot.rotnFail.code === 'no-room') {
                    latch?.add(gives);
                    console.log(`[shelter] inventory full: not crafting ${n} ${gives} from piles (it would be thrown on the ground); building with the blocks held`);
                    continue;
                }
                left -= n;
                if (left <= 0) break;
            }
        }
    } catch (err) {
        console.warn(`[shelter] could not craft ${what}: ${err?.message ?? err}`);
    }
}

/** The dirt piles held, of every kind rotn-data has a dirt recipe for (round 9 B, fix f). */
function pilesHeld(bot) {
    // Each kind of pile once (#336 nit): rotn-data may list one pile for several dirt recipes.
    const kinds = new Map(dirtPileRecipes().map(r => [`${r.name}:${r.meta}`, r]));
    return [...kinds.values()].reduce((k, r) => k + countOf(bot.inventory.items()
        .filter(i => registryName(i.name) === r.name && (i.metadata ?? 0) === r.meta)), 0);
}

/** Whether the bot holds a pickaxe of at least level, after moving one on the cursor or off hand back. */
async function pickaxeFor(bot, level) {
    if (toolLevels(bot, 'pickaxe').some(l => l >= level)) return { ok: true, where: '' };
    // G3 round 2 B: a pickaxe on the cursor or in the off hand is moved back into the inventory
    // (where every equip path looks), and pending slot updates are awaited, before concluding.
    const isPick = (i) => /pickaxe/.test(i.name);
    const moved = await stowCarried(bot, isPick);
    if (moved.length) log(bot, `Moved ${moved.join(' and ')} back into the inventory.`);
    if (toolLevels(bot, 'pickaxe').some(l => l >= level)) return { ok: true, where: '' };
    const where = describeCarried(bot, isPick);
    console.log(`[shelter] pickaxe check: need level ${level}; ${where}`);
    return { ok: false, where };
}

/**
 * Build (or repair) a shelter: choose a site nearby (the bot's own cell when it is usable and needs
 * no more blocks than another), go there, then make every wall and the roof sturdy, from inside.
 * It needs a pickaxe that can dig the walls, so the bot can always get out again (#195 review 2).
 * Each line it logs comes from the bot's own view of the world, never from a command's chat reply.
 *
 * G3 round 6 B: with too few sturdy blocks, cobblestone is first crafted from the rocks held. Still
 * too few, or no pickaxe (after a death): dirt is the fallback, crafted from dirt piles when needed.
 * Without a pickaxe only dirt is placed, and the site needs a side that can be dug out by hand.
 * @param {{site?: Vec3, radius?: number, keepSoft?: boolean, tolerateBody?: boolean, craft?: Function}} [opts] site: repair the
 *   shelter at this feet position; keepSoft: its dirt walls stay (the night routine's repairs);
 *   tolerateBody: a solid block in the bot's space that does not suffocate it stays (siteProblem);
 *   craft: how blocks are crafted (skills.craftRecipe; tests pass their own).
 * @returns {Promise<{closed: boolean, feet: Vec3|null, placed: number, missing: Vec3[], soft: number, line: string}>}
 *   line: what it logged; soft: the dirt blocks in its walls and roof.
 */
export async function buildShelter(bot, { site = null, radius = 4, keepSoft = false, tolerateBody = false, craft = craftRecipe, skip = [], avoid = null, abort = null, floodCheck = false, roofRetry = false, stay = false } = {}) {
    // #470 review 2: skip: cells a mob holds, left out of a repair (the bot has no weapon to hit it out).
    const skipKeys = new Set(skip.map(key));
    // #696 review 2: the pile kinds refused for want of room in this build (craftMore says it once, not per cell).
    const noRoomKinds = new Set();
    // Soak 8 (night 2): noPlace: the search found no site at all (not a site short of blocks or a
    // pickaxe); the night routine then looks for better ground. refused: what refused the sites, and where the bot is.
    const sturdyTally = new Map(), softTally = new Map();
    const searched = { noPlace: false, refused: null };
    const refuse = (feet, missing, line) => { log(bot, line); return { closed: false, feet, placed: 0, missing, soft: 0, line, ...searched }; };
    // Soak 11 (Q3, the lead): a fresh hole with water in the bot's two cells is given up, not sealed: the
    // caller remembers the site (B3). #586 review 2: only pitShelter's roofing of a new hole (floodCheck);
    // a repair of the shelter the bot is in still repairs (siteProblem accepts water at its feet, #296).
    if (site && floodCheck) {
        const f = new Vec3(Math.floor(site.x), Math.floor(site.y), Math.floor(site.z));
        const wet = [f, f.offset(0, 1, 0)].find(c => isLiquid(bot.blockAt(c)));
        if (wet) {
            const r = refuse(f, [], `Giving up the shelter at ${at(f)}: water came into it (${bot.blockAt(wet).name} at ${at(wet)}).`);
            return { ...r, flooded: true, stuck: [f, f.offset(0, 1, 0)] };
        }
    }
    // 1. A sturdy shelter (rock walls); a repair keeps the dirt walls it has.
    // A repair is of the shelter the bot is in: only fire, lava or a solid block there stops it (G3 round 7 B).
    let plan = site ? siteNeeds(bot, site, { accept: keepSoft ? isWall : isSturdy, occupied: true, tolerateBody }) : chooseSite(bot, radius, { tally: sturdyTally, avoid });
    // #711 round 1 finding 3 (S21-pre): a repair (stay) never walks back to its cell: the night's repairs keep the pickaxe
    // in the off hand (hands.KEEP_OFF_HAND), where the pathfinder's dig plan cannot see it. A bot pushed out of the cell
    // gets {outOfCell}, and the night routine re-plans from where it is (a new shelter). #713 review 3: right after the
    // plan, before any pickaxe check or craft (no craft first, and no shortage refusal read as a stall); review 4: also
    // whenever the running action keeps the pickaxe in the off hand, whoever called.
    if (site && (stay || keepsOffHand(bot))) {
        const f = new Vec3(Math.floor(site.x), Math.floor(site.y), Math.floor(site.z));
        if (!bot.entity.position.floored().equals(f)) {
            const r = refuse(f, plan?.todo ?? [], `Not repairing the shelter at ${at(f)}: you are at ${at(bot.entity.position.floored())}, not in its cell (no walk back during a repair).`);
            return { ...r, outOfCell: true };
        }
    }
    const problem = planProblem(plan, site, radius, false, bot, sturdyTally);
    if (!site && !plan) Object.assign(searched, { noPlace: true, refused: `${tallyText(sturdyTally)}; ${standsIn(bot)}` });
    const level = problem ? 0 : exitLevel(bot, plan.feet);
    const pick = await pickaxeFor(bot, level);
    // Without a pickaxe the dirt-wall search is tried before any refusal (#284 review 3): dirt walls
    // already there are kept, so a site the sturdy search had to dig at may need no digging.
    if (problem && pick.ok) return refuse(plan?.feet ?? null, plan?.todo ?? [], problem);
    const sturdy = () => countOf(shelterItems(bot));
    if (pick.ok && sturdy() < plan.blocks) await craftMore(bot, 'cobblestone', plan.blocks - sturdy(), craft);
    // Soak 3, the lead's (c): the blocks the nearby diggers cannot break first (wallItems).
    const diggers = nearbyDiggers(bot);
    const defeat = blockDefeat([...shelterItems(bot), ...softItems(bot)], diggers);
    if (defeat) log(bot, defeat);
    let mode = { items: (b) => wallItems(b, shelterItems(b), diggers), accept: keepSoft ? isWall : isSturdy, abort };

    // 2. The dirt fallback: too few sturdy blocks, or no pickaxe to dig out of rock.
    if (!pick.ok || sturdy() < plan.blocks) {
        const handExit = !pick.ok;
        const soft = site ? siteNeeds(bot, site, { accept: isWall, occupied: true, tolerateBody }) : chooseSite(bot, radius, { accept: isWall, handExit, tally: softTally, avoid });
        // No site for dirt walls either: still no place (a sturdy site short of blocks is a place).
        if (!site && soft) searched.noPlace = false;
        else if (!site && !plan) searched.refused = `${tallyText(softTally)}; ${standsIn(bot)}`;
        // With a pickaxe, the fallback site (it may be another one) must still be one to get out of.
        const softProblem = planProblem(soft, site, radius, handExit, bot, softTally)
            ?? (pick.ok && !soft.handExit && !toolLevels(bot, 'pickaxe').some(l => l >= exitLevel(bot, soft.feet))
                ? `Cannot build the shelter at ${at(soft.feet)}: your pickaxe could not dig out of its walls.` : null);
        // Without a pickaxe only dirt goes in: the bot must be able to dig itself out by hand.
        // Soak 10 (S2, the lead): a repair with no dirt left (and none its piles make) uses logs or
        // planks, which break by hand in the morning; never stone-type blocks without a pickaxe. A repair
        // is any call with a site (#580 nit 6): the routine's repairs, the hole's roof, the morning re-seal.
        const repairWood = !!site && keepSoft && !pick.ok;
        const items = (b) => (pick.ok ? [...shelterItems(b), ...softItems(b)] : repairWood ? [...softItems(b), ...woodItems(b)] : softItems(b));
        const dirtHeld = () => countOf(pick.ok ? items(bot) : softItems(bot));
        if (!softProblem && dirtHeld() < soft.blocks) await craftMore(bot, 'dirt', soft.blocks - dirtHeld(), craft, { latch: noRoomKinds });
        const have = countOf(items(bot));
        if (!softProblem && have >= soft.blocks) {
            plan = soft;
            // Dirt first; logs and planks only once no dirt is left (S2).
            const wallsFrom = (b) => (repairWood && softItems(b).length === 0 ? woodItems(b) : pick.ok ? items(b) : softItems(b));
            mode = { items: (b) => wallItems(b, wallsFrom(b), diggers), accept: isWall, abort, dirt: true };
            if (repairWood && countOf(softItems(bot)) < soft.blocks) log(bot, `No dirt left for all of the repair: ${countOf(softItems(bot))} dirt, then logs or planks (they break by hand in the morning).`);
            log(bot, `Building the shelter with dirt too${pick.ok ? '' : ' (no pickaxe: dirt can be dug out by hand)'}; mobs can dig through dirt.`);
        } else {
            const dirt = countOf(softItems(bot));
            const fallback = softProblem ? `the dirt fallback does not fit here either (${softProblem.replace(/\.$/, '')})`
                : `a shelter with dirt needs ${soft.blocks} blocks, and you have ${have}${pick.ok ? '' : ' dirt'}`;
            if (!pick.ok && problem)
                return refuse(plan?.feet ?? soft?.feet ?? null, plan?.todo ?? [], `Not building a shelter: ${problem.replace(/\.$/, '')}. Without a pickaxe only dirt would do`
                    + ` (Pickaxes: ${pick.where}), but ${fallback}.`);
            // G3 round 9 B (fix f): a dirt shelter fits here, only the dirt is short: say that first.
            // After the death the line began "without a pickaxe", and the model went for rock.
            // #336 review: the ratio from rotn-data's recipe, the piles needed, and the command for them.
            if (!pick.ok && !softProblem) {
                // The pile dirt dug by hand drops: the recipe that gives minecraft:dirt (as agenda.dirtPile).
                const pile = dirtPileRecipes().find(r => r.gives?.name === 'minecraft:dirt') ?? { name: 'betterwithmods:dirt_pile', meta: 0, per: 4 };
                const pileName = formatName(botName(pile.name), pile.meta ?? 0);
                const held = pilesHeld(bot);
                const more = Math.max(pile.per, pile.per * (soft.blocks - dirt) - held);
                return refuse(soft.feet, soft.todo, `Not building a shelter at ${at(soft.feet)}: you have ${dirt} dirt and ${held} dirt piles,`
                    + ` and a dirt shelter needs ${soft.blocks} dirt (${pile.per * soft.blocks} dirt piles: ${pile.per} piles make 1 dirt, which the shelter crafts itself).`
                    + ` Dig dirt or grass by hand with !collectBlocks("${pileName}", ${more}); not with a flint, bone or iron shovel, which gets the dirt block instead.`
                    + ` Without a pickaxe only dirt will do: you could not dig out of rock walls again. Pickaxes: ${pick.where}.`);
            }
            if (!pick.ok)
                return refuse(plan.feet, plan.todo, `Not building a shelter at ${at(plan.feet)}: without a pickaxe${level > 0 ? ` of level ${level}` : ''} you could not dig out of it again.`
                    + ` Pickaxes: ${pick.where}. A dirt shelter could be dug out by hand, but ${fallback}.`);
            return refuse(plan.feet, plan.todo, `A shelter at ${at(plan.feet)} needs ${plan.blocks} sturdy blocks (cobblestone or stone); you have ${sturdy()}.`
                + (dirt > 0 || softProblem ? ` And ${fallback}.` : ''));
        }
    }
    const { feet } = plan;

    if (!bot.entity.position.floored().equals(feet)) {
        try { await goToGoal(bot, new pf.goals.GoalBlock(feet.x, feet.y, feet.z)); } catch { /* checked below */ }
        if (!bot.entity.position.floored().equals(feet))
            return refuse(feet, plan.todo, `Could not reach the shelter site at ${at(feet)}.`);
    }
    if (!await centerIn(bot, feet))
        return refuse(feet, plan.todo, `Could not stand in the middle of the shelter site at ${at(feet)}, so a wall could hit you; not building.`);
    // Gate2 B: a bot mid-jump or bobbing one block up passes the cell check above, and its walls
    // would go up a block too high. It comes to rest on the floor first, or nothing is built.
    // Only a new site's floor top is checked; a repair or a hole shelter (site given) needs the cell.
    const strict = !site;
    if (!await settleOn(bot, feet, { strict })) {
        if (bot.interrupt_code) return refuse(feet, plan.todo, `Not building the shelter at ${at(feet)}: stopped.`);
        // #381 review 2: not a failed build; the night routine plans again at once from where the bot is.
        return { ...refuse(feet, plan.todo, `Not building the shelter at ${at(feet)}: you are not standing on its floor (at ${exactAt(bot)}).`), unsettled: true };
    }

    const interior = new Set([key(feet), key(feet.offset(0, 1, 0))]);
    const roof = feet.offset(0, 2, 0);
    let placed = 0;
    const reasons = new Map(); // cell key -> why it stays open (CX23 soak)
    const seenWall = new Set(); // soak 5 (01:27): cells that were a wall when the loop came to them
    // Building keeps the bot in its cell on purpose: unstuck leaves it alone meanwhile (modes.js).
    bot.rotnStationary = true;
    // #652 review 3: the other-faces retry (FACE_RETRY) only for the hole's roof cell (pitShelter: roofRetry), not
    // for every wall cell (each retry costs a second or more at dusk).
    mode.faceRetryCell = roofRetry ? key(roof) : null;
    try {
        for (const pos of wallsAndRoof(feet)) {
            if (bot.interrupt_code) { reasons.stopped = true; break; }
            // Soak 11 (A1): the caller's stop (a melee mob hit the bot, or holds an opening it repairs).
            // #584 nit 8: also one fillCell saw between its tries: the build ends there (it could close
            // the shelter at a later cell and still say "the repair stopped").
            if (reasons.aborted) { reasons.stopped = true; break; }
            if (reasons.serverRefused) { reasons.stopped = true; break; } // soak 20 (S20a): the stack, not the site
            reasons.placedSoFar = placed;
            reasons.stopRule = !site || roofRetry; // #706 review 1: a new build or a fresh hole, never a repair
            const why = abort?.() ?? null;
            if (why) { reasons.stopped = true; reasons.aborted = why; break; }
            const b = bot.blockAt(pos);
            if (mode.accept(b)) { seenWall.add(key(pos)); continue; }
            if (skipKeys.has(key(pos))) { reasons.set(key(pos), 'a mob holds it (left for later)'); continue; }
            if (!isEmpty(b) && !isLiquid(b)) {
                if (!await breakBlockAt(bot, pos.x, pos.y, pos.z)) { reasons.set(key(pos), `could not break the ${b.name} in it`); continue; }
            }
            if (pos.equals(roof) && !supportFor(roof, interior, (q) => holds(bot.blockAt(q)))) {
                // Nothing next to the roof cell: hold it up with one block on top of a finished wall.
                const prop = propFor(roof, (q) => mode.accept(bot.blockAt(q)), (q) => isEmpty(bot.blockAt(q)));
                if (prop && await fillCell(bot, prop, interior, mode, reasons)) placed++;
            }
            mode.outOfBlocks = false;
            if (await fillCell(bot, pos, interior, mode, reasons)) placed++;
            // Soak 11 (C1): out of blocks part-way with dirt piles left (20:51: "no block left to place"
            // with 36 piles held): craft more from them and try the cell again. #586 nits 3 and 4: by
            // placeOnce's flag (the reason may carry " (hit N times)"), and only where dirt is placed.
            else if (mode.outOfBlocks && mode.dirt && !bot.interrupt_code) {
                const left = wallsAndRoof(feet).filter(q => !mode.accept(bot.blockAt(q))).length;
                await craftMore(bot, 'dirt', left, craft, { latch: noRoomKinds });
                if (mode.items(bot).length) {
                    reasons.delete(key(pos));
                    if (await fillCell(bot, pos, interior, mode, reasons)) placed++;
                }
            }
        }
    } finally {
        bot.rotnStationary = false;
    }
    // CX23 soak: after hitting mobs out of the opening, eat while hurt and too hungry to heal.
    if (site && reasons.fought > 0 && !bot.interrupt_code) {
        const ate = await eatToHeal(bot);
        if (ate?.ate) log(bot, `Ate between fights (health ${bot.health}, food ${ate.before} -> ${bot.food}).`);
    }
    const missing = wallsAndRoof(feet).filter(q => !mode.accept(bot.blockAt(q)));
    // Gate2 B: closed only with the bot at rest on the floor inside it (it settles first).
    const standing = missing.length > 0 || await settleOn(bot, feet, { strict });
    const soft = wallsAndRoof(feet).filter(q => !isSturdy(bot.blockAt(q)) && isSoftWall(bot.blockAt(q))).length;
    const floor = bot.blockAt(feet.offset(0, -1, 0));
    const floorNote = isSturdy(floor) ? '' : ` The floor is ${floor?.name ?? 'unknown'}, not rock.`;
    const softNote = soft > 0 ? ` ${soft} of its walls and roof are dirt, which mobs can dig through.` : '';
    // Soak 11 (G1): never closed with a hostile body in the bot's two cells (21:57: the repair "closed"
    // the pocket with the zombie in it, and the bot died sealed in with it).
    const inside = mobInside(bot, feet);
    const closed = missing.length === 0 && standing && !inside;
    if (inside && missing.length === 0) {
        const text = `Shelter at ${at(feet)} is not closed: ${inside.name ?? 'a mob'} is inside it, at ${at(inside.position.floored())}; placed ${placed}.`;
        log(bot, text);
        return { closed: false, feet, placed, missing, soft: 0, line: text, inside };
    }
    const line = closed
        ? `Shelter closed at ${at(feet)}: placed ${placed} blocks.${softNote}${floorNote}`
        : missing.length === 0
            ? `Shelter at ${at(feet)} is built but you are not standing on its floor (at ${exactAt(bot)}); placed ${placed}.`
            : `Shelter at ${at(feet)} is not closed: ${missing.length} open (${missing.map(q => `${at(q)}: ${reasons.get(key(q)) ?? (reasons.stopped ? 'stopped before it' : seenWall.has(key(q)) ? 'opened during the repair (a wall when checked)' : 'not tried')}`).join('; ')}); placed ${placed}.`;
    log(bot, line);
    // Soak 11 (B3): the cells whose block did not stay (or held the bot's own body), for the caller to remember.
    const stuck = closed ? [] : [...(reasons.stuck ?? [])].map(k => { const [x, y, z] = k.split(',').map(Number); return new Vec3(x, y, z); });
    if (reasons.aborted) return { closed, feet, placed, missing, soft, line, aborted: reasons.aborted, ...(stuck.length ? { stuck } : {}) };
    // Soak 20 (S20a): the server placed nothing from the held stack: no cell is remembered as one that does not stay.
    // #706 review 6: earlier stuck cells (and the hole's roof, review 1) are kept.
    if (reasons.serverRefused && !closed) return { closed, feet, placed, missing, soft, line, serverRefused: reasons.serverRefused, ...(stuck.length ? { stuck } : {}) };
    // Round 9 B (fix d): dirt walls can be dug by any zombie; keep dirt ready, so a repair only places.
    if (closed && soft > 0) {
        const held = countOf(softItems(bot));
        if (held < SHELTER_SPARE.dirt) await craftMore(bot, 'dirt', SHELTER_SPARE.dirt - held, craft, { spare: true, latch: noRoomKinds });
    }
    return { closed, feet, placed, missing, soft, line, ...(stuck.length ? { stuck } : {}) };
}

/** Wait (at most SETTLE.maxMs; a stop ends it, #381 review 4) for the bot to come to rest on the floor of the site at feet. */
async function settleOn(bot, feet, { strict = true } = {}) {
    for (let waited = 0; !onFloorOf(bot, feet, { strict }) && waited < SETTLE.maxMs && !bot.interrupt_code; waited += SETTLE.stepMs)
        await sleep(SETTLE.stepMs);
    return onFloorOf(bot, feet, { strict });
}

/**
 * Soak 3 (rotn-v0.1.5), the lead's (b): with no weapon, the bot does not repair under a mob that holds
 * an open cell (it placed nothing, "a zombie stands in it", and was hit for 6-8 until it died).
 * #470 review 1: a cell is held when the mob's body is in it (mobIn); for a wall cell only, also when
 * the mob's body reaches within `margin` past the cell's outer face (about to step in). Never for
 * the roof or the floor. The low-health rule that starts a back-away is per mob (threats.maxHitOf,
 * PR 5; it was BACK_AWAY.lowHealth, 8): back away if possible, else hit back.
 */
export const BACK_AWAY = { margin: 0.15, centerMs: 2000, overAbove: 1.5 };

/** The open cells a hostile mob (threats.shelterEnemy) holds: [{cell, mob}]. */
export function heldCells(bot, site, open = []) {
    const p = new Vec3(Math.floor(site.x), Math.floor(site.y), Math.floor(site.z));
    const mobs = Object.values(bot.entities ?? {}).filter(e => e && e !== bot.entity && e.position && shelterEnemy(e));
    const out = [];
    for (const cell of open) {
        const inIt = mobIn(bot, cell);
        if (inIt && shelterEnemy(inIt)) { out.push({ cell, mob: inIt }); continue; }
        // Soak 11 (A4): a mob standing on or just over the open cell, in its column (21:04: the zombie
        // dug the shaft from above, "over the cell", and the opening looked free): it holds the cell too.
        const over = mobs.find(e => Math.floor(e.position.x) === cell.x && Math.floor(e.position.z) === cell.z
            && e.position.y >= cell.y + 1 - 1e-6 && e.position.y < cell.y + 1 + BACK_AWAY.overAbove);
        if (over) { out.push({ cell, mob: over }); continue; }
        const dx = cell.x - p.x, dz = cell.z - p.z;
        const wall = (cell.y === p.y || cell.y === p.y + 1) && Math.abs(dx) + Math.abs(dz) === 1;
        if (!wall) continue;
        // The cell stretched outward (away from the bot) by margin; the mob's box (half width 0.3) overlapping it.
        const lo = (v, d) => (d < 0 ? v - BACK_AWAY.margin : v), hi = (v, d) => (d > 0 ? v + 1 + BACK_AWAY.margin : v + 1);
        const mob = mobs.find(e => {
            const w = (e.width ?? 0.6) / 2, h = e.height ?? 1.8;
            return e.position.x + w > lo(cell.x, dx) && e.position.x - w < hi(cell.x, dx)
                && e.position.z + w > lo(cell.z, dz) && e.position.z - w < hi(cell.z, dz)
                && e.position.y < cell.y + 1 && e.position.y + h > cell.y;
        });
        if (mob) out.push({ cell, mob });
    }
    return out;
}

const wallLike = (b) => !!b && b.boundingBox === 'block' && !isLiquid(b) && !hazardOf(b) && !hurtsOnContact(b);
const byHand = (b) => isEmpty(b) || (wallLike(b) && handDiggable(b) && !isTreePart(b));

/**
 * Where to back away to: the 1x2 column next to the shelter on a side with no opening (the side
 * across from an opening first), dug by hand, whose own other sides, roof and floor are all solid
 * (a hole shelter or a hillside: never out into the open), with nothing that would fall in; and two
 * blocks held to seal the shelter's own column behind. Null when there is none.
 * @returns {{dir: Vec3, to: Vec3, dig: Vec3[], seal: Vec3[]}|null}
 */
export function retreatPlan(bot, site, open = []) {
    const p = new Vec3(Math.floor(site.x), Math.floor(site.y), Math.floor(site.z));
    const openKeys = new Set(open.map(key));
    const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    const isOpenSide = (d) => openKeys.has(key(p.plus(d))) || openKeys.has(key(p.plus(d).offset(0, 1, 0)));
    const across = (d) => sides.some(o => isOpenSide(o) && o.x === -d.x && o.z === -d.z);
    // #472 follow-up 1: dirt piles count (crafted into dirt before the seal): a hole dug with nothing
    // held leaves piles, not dirt blocks.
    const held = countOf(shelterItems(bot)) + placeableDirt(bot.inventory.items());
    if (held < 2) return null;
    const candidates = sides.filter(d => !isOpenSide(d)).sort((a, b) => across(b) - across(a));
    for (const d of candidates) {
        const r0 = p.plus(d), r1 = r0.offset(0, 1, 0);
        if (![r0, r1].every(c => byHand(bot.blockAt(c)) && !mobIn(bot, c))) continue;
        if (isFalling(bot.blockAt(r1.offset(0, 1, 0)))) continue;
        const perp = [new Vec3(d.z, 0, d.x), new Vec3(-d.z, 0, -d.x)];
        const around = [r0.plus(d), r1.plus(d), ...perp.flatMap(q => [r0.plus(q), r1.plus(q)]), r1.offset(0, 1, 0), r0.offset(0, -1, 0)];
        if (!around.every(c => !openKeys.has(key(c)) && wallLike(bot.blockAt(c)))) continue;
        return { dir: d, to: r0, dig: [r1, r0].filter(c => !isEmpty(bot.blockAt(c))), seal: [p, p.offset(0, 1, 0)] };
    }
    return null;
}

/**
 * Back away (retreatPlan): dig the column by hand, step into its middle, and seal the shelter's
 * own column behind with held blocks (sturdy first, then dirt). Returns {site} (the new feet) when
 * the bot is in the new column with both cells behind it filled, else {why}.
 */
export async function backAway(bot, plan, { craft = craftRecipe } = {}) {
    // #474 review 2: the seal's blocks first, before any dig or step: piles crafted into dirt and
    // checked. Still short: nothing is dug and the bot does not move.
    const have = () => countOf(shelterItems(bot)) + countOf(softItems(bot));
    if (have() < plan.seal.length) await craftMore(bot, 'dirt', plan.seal.length - have(), craft);
    if (have() < plan.seal.length) return { why: `only ${have()} of the ${plan.seal.length} blocks to seal with (no more dirt crafted from piles)` };
    // Soak 20 (S20b, 5c): the off-hand pickaxe back there right after the digs (the death at 01:47:34 came here).
    const failed = await withOffHandPickaxe(bot, async () => {
        for (const c of plan.dig) {
            if (!isEmpty(bot.blockAt(c)) && !await breakBlockAt(bot, c.x, c.y, c.z)) return { why: `could not dig ${at(c)}` };
        }
        return null;
    });
    if (failed) return failed;
    await centerIn(bot, plan.to, { timeoutMs: BACK_AWAY.centerMs });
    if (!bot.entity.position.floored().equals(plan.to)) return { why: `could not step into ${at(plan.to)}` };
    // From here on the bot is in plan.to: a seal that fails leaves it there (#470 review 3: the night
    // routine holds or repairs at plan.to, never a fresh build beside the mob).
    const interior = new Set([key(plan.to), key(plan.to.offset(0, 1, 0))]);
    const mode = { items: (b) => wallItems(b, [...shelterItems(b), ...softItems(b)], nearbyDiggers(b)), accept: isWall };
    for (const c of plan.seal) {
        if (!await fillCell(bot, c, interior, mode)) return { why: `could not seal ${at(c)}` };
    }
    log(bot, `Backed away from the opening into ${at(plan.to)} and sealed ${plan.seal.map(at).join(' and ')} behind.`);
    return { site: plan.to };
}

/**
 * Soak 3, the lead's (c), from rotn-data's mob-digging.json (Epic Siege Mod + ESM-Tweaks): zombies
 * and the other diggers dig toward their target, but with Requires Tools on they dig only blocks that
 * need no tool (dirt, sand, gravel, wood, glass) unless they hold the right tool (a zombie may pick up
 * the bot's lost pickaxe). Zombie Players are no diggers in mob-digging.json, whatever they hold.
 * range: the diggers looked at; assumed: who comes when none is loaded yet (night brings zombies).
 */
export const DIGGERS = { range: 32, assumed: ['minecraft:zombie'] };

const entityRegistryName = (n) => (typeof n === 'string' && n.includes(':') ? n : `minecraft:${n}`);

/** The tool classes a mob holds in either hand ([{type, level}], rotn-data's item tool classes). */
export function heldTools(e) {
    const items = [e?.heldItem, ...(Array.isArray(e?.equipment) ? e.equipment.slice(0, 2) : [])].filter(i => typeof i?.name === 'string');
    const out = new Map(); // #472 nit 4: heldItem is also equipment[0]: each class once, at its best level
    for (const i of items) {
        let classes = null;
        try { classes = getItem(registryName(i.name))?.toolClasses ?? null; } catch { classes = null; }
        for (const [type, level] of Object.entries(classes ?? {})) {
            if (Number.isFinite(level) && level > (out.get(type) ?? -Infinity)) out.set(type, level);
        }
    }
    return [...out].map(([type, level]) => ({ type, level }));
}

/** The digging mobs within range ([{name, held}]), else DIGGERS.assumed with empty hands. */
export function nearbyDiggers(bot, range = DIGGERS.range) {
    // assumed: no digger loaded (the empty-handed zombie stands in); blockDefeat names only real ones.
    const here = bot?.entity?.position;
    const list = [];
    for (const e of Object.values(bot?.entities ?? {})) {
        if (!e || e === bot.entity || !e.position || typeof e.name !== 'string') continue;
        if (here && e.position.distanceTo(here) > range) continue;
        const name = entityRegistryName(e.name);
        let digs = null;
        try { digs = mobDigging(name); } catch { digs = null; }
        if (digs) list.push({ name, held: heldTools(e) });
    }
    return list.length ? list : DIGGERS.assumed.map(name => ({ name, held: [], assumed: true }));
}

/**
 * Whether no digger can dig the block this item places (canMobDig; an unknown block or an uncertain
 * hardness counts as diggable: fail safe).
 */
export function mobProof(item, diggers) {
    const block = (() => { try { return registryName(item.name); } catch { return null; } })();
    if (!block) return false;
    return diggers.every(d => {
        let r = null;
        try { r = canMobDig(d.name, block, { meta: item.metadata ?? 0, held: d.held }); } catch { r = null; }
        return !!r && !r.canDig && !r.uncertain;
    });
}

/** Wall, roof and seal stacks in order: the ones the diggers cannot break first, cobblestone first among those, then the biggest. */
export function wallItems(bot, items, diggers = nearbyDiggers(bot)) {
    const proof = new Map(items.map(i => [i, mobProof(i, diggers)]));
    return [...items].sort((a, b) => (proof.get(b) - proof.get(a)) || ((b.name === 'cobblestone') - (a.name === 'cobblestone')) || (b.count - a.count));
}

const article = (word) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);

/**
 * #472 nit 2: when no held block stops a digger that is really near (not the assumed one), the line
 * naming the mob that defeats the best block (wallItems' first) and how: the tool it holds, or by
 * hand (a block that needs no tool, or a digger that needs none). Null when a block stops them all,
 * nothing is held, or no digger is loaded.
 */
export function blockDefeat(items, diggers) {
    const real = diggers.filter(d => !d.assumed);
    if (!items.length || !real.length || items.some(i => mobProof(i, real))) return null;
    const best = wallItems(null, items, real)[0];
    const block = (() => { try { return registryName(best.name); } catch { return null; } })();
    for (const d of real) {
        let r = null;
        try { r = canMobDig(d.name, block, { meta: best.metadata ?? 0, held: d.held }); } catch { r = null; }
        if (r && !r.canDig && !r.uncertain) continue;
        const mob = article(d.name.replace(/^minecraft:/, ''));
        const how = r?.canDig && !r.byHand && r.needs ? `holds ${article(r.needs.type)}` : 'digs it by hand';
        return `${mob[0].toUpperCase()}${mob.slice(1)} near ${how}: none of the blocks you hold stops it (best: ${best.name}).`;
    }
    return null;
}
