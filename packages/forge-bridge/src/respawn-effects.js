// The bot's effects after a respawn (soak 14).
//
// patches/mineflayer (entities.js) empties bot.entity.effects on every respawn packet, as the
// vanilla client does: its new player entity has no effects, and the server sends no
// remove_entity_effect for those of the entity that died. mineflayer kept them, so a starvation
// death's Mining Fatigue IV (Hunger Overhaul, food 1 or less) stayed in bot.entity.effects and
// every later bot.digTime read it: dirt by hand 926 s instead of 0.75 s, and digs hung until a
// caller's limit. The patch emits respawnEffectsCleared with the dropped effects; this logs them
// once per respawn, so a soak shows what a death left behind.
//
// Soak 20: the patch (inventory.js) also sends the client's held slot again on every respawn packet. A death's
// respawn (PlayerList.recreatePlayerEntity) gives the player a new inventory with held slot 0 and sends no
// held_item_slot, while Corpse Complex puts the kept main hand back at its old index; mineflayer kept its
// quickBarSlot and never sent it again, so every place and hit went out with the server's slot 0 (in soak 20 the
// spawn scroll, which lifescroll puts back at index 0). It emits respawnHeldSlotSent; this logs the slot and the
// hotbar once the respawn's window 0 has come (the server sends it right after the respawn), else after 2 s.

const ATTACHED = Symbol.for('mindcraft-rotn.respawnEffectsLog');

/** "MiningFatigue:3 Slowness:1": each effect's registry name (else its id) and its amplifier. */
export function effectList(registry, effects) {
    return (effects ?? []).map((e) => `${registry?.effects?.[e?.id]?.name ?? e?.id}:${e?.amplifier ?? '?'}`).join(' ');
}

/** How long the held-slot line waits for the respawn's window 0 before it prints the client's view. */
export const HELD_SLOT_WINDOW_MS = 2000;

/** "36 stick x1, 37 empty, ..., 40 cobblestone x7 (held)": hotbar slots 36-44, name[:meta] and count. */
export function hotbarList(slots, held) {
    return Array.from({ length: 9 }, (_, i) => {
        const it = slots?.[36 + i];
        const what = it ? `${it.name ?? it.type}${it.metadata ? ':' + it.metadata : ''} x${it.count}` : 'empty';
        return `${36 + i} ${what}${i === held ? ' (held)' : ''}`;
    }).join(', ');
}

/** The held-slot line: the slot sent again (hotbar index and window slot), then the hotbar. */
export function heldSlotLine(slot, slots, { window = true } = {}) {
    return `respawn: held slot ${slot} (window slot ${36 + slot}) sent again (the new player holds slot 0 until told); `
        + `hotbar ${hotbarList(slots, slot)}${window ? '' : ` (no window 0 from the server within ${HELD_SLOT_WINDOW_MS / 1000} s: the client's view)`}`;
}

/**
 * Logs `respawn: dropped stale effects ...` for each respawn that dropped any, and `respawn: held slot N sent
 * again ...` for each respawn that sent the held slot. Once per bot.
 * @returns {{respawns: number, dropped: number, heldSlot: {sent: number}}} a live count: respawns that dropped
 *   effects, effects dropped, and respawns that sent the held slot again
 */
export function attachRespawnEffectsLog(bot, { log = (m) => console.log(`[forge-bridge] ${m}`) } = {}) {
    if (bot[ATTACHED]) return bot[ATTACHED];
    const report = { respawns: 0, dropped: 0, heldSlot: { sent: 0 } };
    bot[ATTACHED] = report;
    bot.on('respawnEffectsCleared', (effects) => {
        report.respawns++;
        report.dropped += effects?.length ?? 0;
        log(`respawn: dropped stale effects ${effectList(bot.registry, effects)} (effect:amplifier; the new player entity has none)`);
    });
    bot.on('respawnHeldSlotSent', (slot) => {
        report.heldSlot.sent++;
        let done = false;
        const write = (window) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            bot.removeListener('setWindowItems:0', onWindow);
            // #703 review 3: from a timer or an event, a logger that throws must not become an uncaught error.
            try { log(heldSlotLine(slot, bot.inventory?.slots, { window })); } catch { /* the line is lost, nothing else */ }
        };
        const onWindow = () => write(true);
        const timer = setTimeout(() => write(false), HELD_SLOT_WINDOW_MS);
        timer.unref?.();
        bot.on('setWindowItems:0', onWindow);
    });
    return report;
}
