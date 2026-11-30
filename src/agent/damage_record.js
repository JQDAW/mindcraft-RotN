// The bot's last damage (bot.lastDamageTime, bot.lastDamageTaken), which self_preservation and
// threats.js read. Upstream set it in Agent.startEvents; it is here so it can be tested.
// G3 round 10 A: the fatal hit (20 health to 0) was still the "last damage" after the respawn,
// so at full health self_preservation saw "damage >= health" within 3 s, said "I'm dying!" at the
// spawn point and fled 20 blocks. A death now clears the record: the respawned bot took no damage.

/**
 * #453 review 1: a fall counts as the damage's cause when the bot dropped more than FALL.minDrop
 * blocks (1.12 fall damage starts past 3) and landed within FALL.landedMs of the damage, or is
 * still in the air that far below where it left the ground.
 * Not yet seen live (#453 nit 3): this relies on the 'move' event with onGround (from the position
 * packets) arriving around the 'health' packet of the landing; either order is covered (landed
 * within FALL.landedMs, or still in the air below the take-off point), but the real order and
 * timing on this server are to be confirmed in the next live run.
 */
import { mobLikeHurt } from './library/threats.js';

export const FALL = { minDrop: 3, landedMs: 1000 };

/**
 * Keep bot.lastDamageTime/lastDamageTaken from the 'health' events, and bot.lastDamageCause: 'fall'
 * or 'starving' (food 0 and 1 damage) when the world, not a mob, did it, else null (#453 review 1:
 * threats.js never takes those for an animal's hit). A 'death' clears them.
 */
export function bindDamageRecord(bot) {
    let prevHealth = bot.health;
    let air = null; // {fromY}: where the bot left the ground
    let landed = null; // {at, drop}: the last landing
    bot.lastDamageTime = 0;
    bot.lastDamageTaken = 0;
    bot.lastDamageCause = null;
    bot.lastMobHitAt = 0; // #708 round 4 review 1: the last drop a mob's hit may have done (threats.mobLikeHurt)
    bot.on('move', () => {
        const e = bot.entity;
        if (!e?.position) return;
        if (e.onGround) {
            if (air) { landed = { at: Date.now(), drop: air.fromY - e.position.y }; air = null; }
        } else if (!air) air = { fromY: e.position.y };
    });
    bot.on('health', () => {
        if (bot.health < prevHealth) {
            const now = Date.now();
            bot.lastDamageTime = now;
            bot.lastDamageTaken = prevHealth - bot.health;
            const y = bot.entity?.position?.y;
            const fell = (landed && now - landed.at <= FALL.landedMs && landed.drop > FALL.minDrop)
                || (air && Number.isFinite(y) && air.fromY - y > FALL.minDrop);
            const starving = bot.food === 0 && bot.lastDamageTaken <= 1;
            bot.lastDamageCause = fell ? 'fall' : starving ? 'starving' : null;
            // #708 round 4 review 1: every mob-like drop is kept (the repair's abort asks "any since it started", not only
            // the last drop, which a 1-point tick after the hit would hide).
            // #708 round 5 nit 3: a throwing check (bot.blockAt for the lava test) must not skip prevHealth below.
            try { if (!bot.lastDamageCause && mobLikeHurt(bot)) bot.lastMobHitAt = now; }
            catch (err) { console.warn(`[damage] the mob-hit check failed (${err?.message ?? err}); the drop is not counted as a mob's hit`); }
        }
        prevHealth = bot.health;
    });
    bot.on('death', () => {
        bot.lastMobHitAt = 0;
        bot.lastDamageTime = 0;
        bot.lastDamageTaken = 0;
        bot.lastDamageCause = null;
        air = null;
        landed = null;
    });
}
