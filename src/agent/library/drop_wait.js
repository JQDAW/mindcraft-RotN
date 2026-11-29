// Soak 19 C (/home/rv/s19-plan-skills.md C, the lead's answer 5; net-forge's answers in /home/rv/s19-netforge.md, section 2).
// After a by-hand break, the collect looked for the drop at once: 64 "[collect] no X yet" lines in soak 19, 56 of them
// "no pickup wait; items near: none; the cell is now air". j:690-719: !collectBlocks("pyrotech:rock", 1) broke a pile,
// "Picked up 0 items", "Collected 0", and the retry's pile was counted only later (the server had picked it up).
// net-forge: bot.dig resolves when the STOP is sent (the cell reads air from the client's own prediction); on this server
// the drop's spawn_entity comes before the block change, in the same tick; the server picks the drop up by itself about
// 500-550 ms after the STOP when the bot is in reach (a collect packet naming the bot, then entity_destroy and the
// set_slot next tick); and an accepted window click can swallow that set_slot (#664's rule). So: wait for the drop,
// end on the held count rising (not on the entity going), name the case of a collect with the count not risen yet, and
// send no window click inside the wait.

/**
 * spawnMs: the wait for the drop (or the count) after the dig; pickupMs: then for the count; near: from the cell's centre.
 * lowSpawnMs (the lead): the spawn wait for a block whose world rule can give nothing (countRange min 0: grass tinder, a
 * dead bush, leaves' sticks): a rare-drop collect may break up to 60 empties, and the spawn comes about one round trip
 * after the STOP (net-forge). A drop that shows still gets the whole pickupMs.
 */
export const DROP_WAIT = { spawnMs: 1000, lowSpawnMs: 300, pickupMs: 1000, pollMs: 50, near: 1.5 };

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const at = (p) => `${p.x}, ${p.y}, ${p.z}`;

/**
 * After a by-hand dig of `block` that gave nothing at once: wait for its drop and its pickup. gained(): whether the held
 * count of what the collect wants rose since the attempt began. #697 review 1: gave(): what else the bot holds more of
 * since before the dig ([[key, n]]; grass gives plant fiber about twice as often as tinder), which ends the wait too.
 * pickup(): the walk to the items near (no window click); called once, after the spawn wait (at once when the count
 * already rose). before: the item entity ids there before the dig (#697 review 6: not this drop). Returns {outcome, line}:
 * 'counted' (at once: no line), 'picked', 'other' (something else came in: not the target), 'server' (a collect naming
 * the bot was seen and nothing has risen yet), 'left' (seen, still on the ground), 'gone' (seen, gone with no collect of
 * the bot and nothing risen), 'none' (no drop seen) or 'stopped'.
 */
export async function awaitDrop(bot, block, { gained = () => false, gave = () => [], target = 'the item', pickup = null, stopped = () => false, spawnMs = DROP_WAIT.spawnMs, before = null } = {}) {
    const start = Date.now();
    const cell = block.position;
    const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const doPickup = async () => { if (pickup) { try { await pickup(); } catch { /* the pickup says why */ } } };
    const other = () => { try { return gave() ?? []; } catch { return []; } };
    const rose = () => gained() || other().length > 0;
    if (gained()) { await doPickup(); return { outcome: 'counted', line: null }; }
    const centre = { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 };
    const nearAny = (e) => !!e && e.name === 'item' && !!e.position && dist(e.position, centre) <= DROP_WAIT.near;
    const nearCell = (e) => nearAny(e) && !before?.has(e.id);
    const self = bot.entity;
    let seen = Object.values(bot.entities ?? {}).find(nearCell) ?? null;
    let seenAt = seen ? start : null;
    let collectAt = null, collectedSeen = false;
    // The listeners never throw (a throwing listener would break the client's packet handling).
    const onSpawn = (e) => { try { if (!seen && nearCell(e)) { seen = e; seenAt = Date.now(); } } catch { /* ignored */ } };
    const onCollect = (collector, collected) => {
        try {
            const mine = collector === self || (collector?.id != null && collector.id === self?.id);
            // #697 round 2 nit 1: a collect of any item near the cell, an older one too (the new drop may have merged
            // into it on the server, and its set_slot be swallowed: 'server', not 'gone').
            const isSeen = !!seen && (collected === seen || (collected?.id != null && collected.id === seen.id));
            if (mine && collectAt === null && (!seen || isSeen || nearAny(collected))) { collectAt = Date.now(); collectedSeen = isSeen; }
        } catch { /* ignored */ }
    };
    try { bot.on?.('entitySpawn', onSpawn); bot.on?.('playerCollect', onCollect); } catch { /* no events */ }
    const ms = (t) => `${t - start} ms`;
    const where = `[collect] the drop of ${block.name} at ${at(cell)}`;
    // #697 review 4: a stop says so in the journal too.
    const stop = () => ({ outcome: 'stopped', line: `${where}: wait stopped after ${ms(Date.now())}` });
    const ended = (seenText) => {
        if (gained()) return { outcome: 'picked', line: `${where}: ${seenText}, picked up after ${ms(Date.now())}` };
        const got = other();
        if (got.length) return { outcome: 'other', line: `${where}: ${seenText}, picked up after ${ms(Date.now())}, not ${target} (it gave ${got.map(([k, n]) => `${n} ${k}`).join(', ')})` };
        return null;
    };
    try {
        // 1. The drop's spawn, a collect of the bot, or something held rising (the server picked it up by itself). Bounded
        // by polls as well as by the clock (a clock that stalls or jumps must not stretch the wait).
        const polls = (n) => Math.max(1, Math.ceil(n / DROP_WAIT.pollMs));
        for (let k = 0; !seen && collectAt === null && !rose() && k < polls(spawnMs) && Date.now() - start < spawnMs; k++) {
            if (stopped()) return stop();
            await wait(DROP_WAIT.pollMs);
        }
        if (!seen && collectAt === null && !rose()) {
            await doPickup();
            return ended('no drop seen') ?? { outcome: 'none', line: `${where}: none after ${ms(Date.now())}` };
        }
        // 2. The walk to it (no window click), then the held items, up to pickupMs from here: any rise ends it.
        await doPickup();
        const from = Date.now();
        for (let k = 0; !rose() && k < polls(DROP_WAIT.pickupMs) && Date.now() - from < DROP_WAIT.pickupMs; k++) {
            if (stopped()) return stop();
            await wait(DROP_WAIT.pollMs);
        }
        const seenText = seen ? `seen after ${ms(seenAt)}` : 'no drop seen';
        const done = ended(seenText);
        if (done) return done;
        // #702 review 5: the bot collected an older item while the drop it saw is still on the ground: 'left', not 'server'.
        const seenLeft = !!seen && !!bot.entities?.[seen.id];
        if (collectAt !== null && !(seenLeft && !collectedSeen)) return { outcome: 'server', line: `${where}: ${seenText}, picked up by the server (its collect after ${ms(collectAt)}), inventory not updated yet` };
        if (seenLeft) return { outcome: 'left', line: `${where}: ${seenText}, not picked up (still on the ground after ${ms(Date.now())})` };
        return { outcome: 'gone', line: `${where}: ${seenText}, gone with no pickup by the bot` };
    } finally {
        try { bot.removeListener?.('entitySpawn', onSpawn); bot.removeListener?.('playerCollect', onCollect); } catch { /* gone */ }
    }
}
