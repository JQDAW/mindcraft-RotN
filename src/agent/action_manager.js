import { safeStack } from './safe_error.js';
import { clearReplan } from './replan.js';
import { handsBefore, handsAfter } from './library/hands.js';

/** #668 review: how long a command waits for a running escape (escape.ESCAPE_DAY.totalMs and a margin; a test pins it). */
export const ESCAPE_WAIT = { maxMs: 5 * 60_000 + 10_000, stepMs: 200 };

export class ActionManager {
    constructor(agent) {
        this.agent = agent;
        this.executing = false;
        this.currentActionLabel = '';
        this.currentActionFn = null;
        this.timedout = false;
        this.interruptedBy = null; // #619 review 6: the label of an action stopping the current one
        this.resume_func = null;
        this.resume_name = '';
        this.last_action_time = 0;
        this.recent_action_counter = 0;
    }

    async resumeAction(actionFn, timeout) {
        return this._executeResume(actionFn, timeout);
    }

    // keepReplan: an automatic job (the night routine's, the walk away after a respawn), not a
    // fresh decision: a pending re-plan request is kept (#463 review 1).
    async runAction(actionLabel, actionFn, { timeout, resume = false, keepReplan = false } = {}) {
        if (resume) {
            return this._executeResume(actionLabel, actionFn, timeout);
        } else {
            return this._executeAction(actionLabel, actionFn, timeout, { keepReplan });
        }
    }

    async stop() {
        if (!this.executing) return;
        // #667 review 1: a waiting command sees that the escape was stopped (round 2 nit: only a stop that stops something,
        // so a waiter that starts after the escape ended by itself does not drop the next waiter).
        this.stopSeq = (this.stopSeq ?? 0) + 1;
        const timeout = setTimeout(() => {
            this.agent.cleanKill('Code execution refused stop after 10 seconds. Killing process.');
        }, 10000);
        while (this.executing) {
            this.agent.requestInterrupt();
            console.log('waiting for code to finish executing...');
            await new Promise(resolve => setTimeout(resolve, 300));
        }
        clearTimeout(timeout);
    } 

    cancelResume() {
        this.resume_func = null;
        this.resume_name = null;
    }

    async _executeResume(actionLabel = null, actionFn = null, timeout = 10) {
        const new_resume = actionFn != null;
        if (new_resume) { // start new resume
            this.resume_func = actionFn;
            assert(actionLabel != null, 'actionLabel is required for new resume');
            this.resume_name = actionLabel;
        }
        if (this.resume_func != null && (this.agent.isIdle() || new_resume) && (!this.agent.self_prompter.isActive() || new_resume)) {
            this.currentActionLabel = this.resume_name;
            let res = await this._executeAction(this.resume_name, this.resume_func, timeout);
            this.currentActionLabel = '';
            return res;
        } else {
            return { success: false, message: null, interrupted: false, timedout: false };
        }
    }

    async _executeAction(actionLabel, actionFn, timeout = 10, { keepReplan = false } = {}) {
        let TIMEOUT;
        try {
            if (this.last_action_time > 0) {
                let time_diff = Date.now() - this.last_action_time;
                if (time_diff < 20) {
                    this.recent_action_counter++;
                }
                else {
                    this.recent_action_counter = 0;
                }
                if (this.recent_action_counter > 3) {
                    console.warn('Fast action loop detected, cancelling resume.');
                    this.cancelResume(); // likely cause of repetition
                }
                if (this.recent_action_counter > 5) {
                    console.error('Infinite action loop detected, shutting down.');
                    this.agent.cleanKill('Infinite action loop detected, shutting down.');
                    return { success: false, message: 'Infinite action loop detected, shutting down.', interrupted: false, timedout: false };
                }
            }
            this.last_action_time = Date.now();
            console.log('executing code...\n');

            // #668 review (soak 17, 18:07:35: the model's !craftRecipe cut the running escape): a command while the escape
            // climbs out (bot.rotnClimbing) waits for it to end (at most ESCAPE_WAIT.maxMs), then runs; reflexes ("mode:")
            // still interrupt, and !stop stops it at once (it does not come through here).
            // #667 review 1: it runs only after an escape that ended by itself; a stop meanwhile (!stop, a death, the night
            // routine, a reflex: each goes through stop()) or another action taking over returns it as interrupted.
            const climbing = () => this.agent.bot?.rotnClimbing === true;
            if (this.executing && climbing() && String(actionLabel).startsWith('action:')) {
                const escapeLabel = this.currentActionLabel;
                console.log(`[action] "${actionLabel}" waits for the escape ("${escapeLabel}") to end: getting out comes first`);
                const t0 = Date.now();
                const stops = this.stopSeq ?? 0;
                // Every other action stops the escape first (stop()), so a stop is how it ends otherwise; the wait ends once
                // the escape's action is no longer the current one.
                const stopped = () => (this.stopSeq ?? 0) !== stops;
                while (this.executing && this.currentActionLabel === escapeLabel && climbing() && Date.now() - t0 < ESCAPE_WAIT.maxMs && !stopped()) await new Promise(r => setTimeout(r, ESCAPE_WAIT.stepMs));
                const why = stopped() ? 'it was stopped' : this.agent.bot?.health <= 0 ? 'the bot died' : null;
                if (why) {
                    console.log(`[action] "${actionLabel}" not run: the escape it waited for ended otherwise (${why})`);
                    return { success: false, message: `Not run: it waited for the escape, which ended otherwise (${why}). Send it again if it still fits.`, interrupted: true, timedout: false };
                }
            }

            // await current action to finish (executing=false), with 10 seconds timeout
            // also tell agent.bot to stop various actions
            if (this.executing) {
                console.log(`action "${actionLabel}" trying to interrupt current action "${this.currentActionLabel}"`);
                // #619 review 6: the interrupted action skips its re-arm (this one's after-step does it).
                this.interruptedBy = actionLabel;
            }
            try { await this.stop(); } finally { this.interruptedBy = null; }

            // clear bot logs and reset interrupt code
            this.agent.clearBotLogs();

            // A new player or LLM command ("action:...") is a fresh decision: a pending
            // reflex re-plan request is stale and must not cause an extra LLM call later
            // (A4b). Reflexes ("mode:") and the NPC subsystem ("npc:", "itemGoal:",
            // "BuildGoal") keep it (A4c, #126 review).
            if (String(actionLabel).startsWith('action:') && !keepReplan)
                clearReplan(this.agent, `a new action started (${actionLabel})`);

            this.executing = true;
            this.currentActionLabel = actionLabel;
            this.currentActionFn = actionFn;
            // Soak 17 T (#665 review 7): which action is current, for state that holds only while it runs (the collect
            // floor, library/movements.js): a new number at each start and at each end.
            const seqBot = this.agent.bot;
            if (seqBot) seqBot.rotnActionSeq = (seqBot.rotnActionSeq ?? 0) + 1;
            // #713 review 4: the running action's label, for skills that act by it (shelter.buildShelter's stay under the
            // night's off-hand labels, hands.keepsOffHand); cleared when the action's function ends.
            if (seqBot) seqBot.rotnActionLabel = actionLabel;

            // timeout in minutes
            if (timeout > 0) {
                TIMEOUT = this._startTimeout(timeout);
            }

            // start the action
            // Soak 15 (the hands rule at the action boundary): the off-hand pickaxe where the tool choosers look, a
            // clear cursor and an empty 2x2 grid before it; the pickaxe back in the off hand and the weapon in the
            // main hand after it (rearmWeapon), however it ends.
            const bot = this.agent.bot;
            const before = handsBefore(bot, actionLabel); // null: nothing to move (no await)
            if (before) await before;
            try { await actionFn(); }
            finally {
                if (seqBot) seqBot.rotnActionSeq = (seqBot.rotnActionSeq ?? 0) + 1; // soak 17 T: this action is over
                if (seqBot && seqBot.rotnActionLabel === actionLabel) seqBot.rotnActionLabel = null;
                await handsAfter(bot, actionLabel, { interruptedBy: this.interruptedBy });
            }

            // mark action as finished + cleanup
            this.executing = false;
            this.currentActionLabel = '';
            this.currentActionFn = null;
            clearTimeout(TIMEOUT);

            // get bot activity summary
            let output = this.getBotOutputSummary(actionLabel);
            let interrupted = this.agent.bot.interrupt_code;
            let timedout = this.timedout;
            this.agent.clearBotLogs();

            // if not interrupted and not generating, emit idle event
            if (!interrupted) {
                this.agent.bot.emit('idle');
            }

            // return action status report
            return { success: true, message: output, interrupted, timedout };
        } catch (err) {
            this.executing = false;
            this.currentActionLabel = '';
            this.currentActionFn = null;
            clearTimeout(TIMEOUT);
            this.cancelResume();
            // A safe summary and the stack frames, never the whole error object.
            console.error("Code execution triggered catch:", safeStack(err));
            await this.stop();

            // The agent (and the LLM) gets the same capped, redacted summary and
            // a few frames, never the raw error text or stack.
            let message = this.getBotOutputSummary(actionLabel) +
                '!!Code threw exception!!\n' +
                'Error: ' + safeStack(err, { maxFrames: 4 }) + '\n';

            let interrupted = this.agent.bot.interrupt_code;
            this.agent.clearBotLogs();
            if (!interrupted) {
                this.agent.bot.emit('idle');
            }
            return { success: false, message, interrupted, timedout: false };
        }
    }

    getBotOutputSummary(label = '') {
        const { bot } = this.agent;
        if (bot.interrupt_code && !this.timedout) {
            // The interrupted action's output still goes to the log, never to the LLM (G3 round 10
            // A: a collect interrupted by a reflex left only "got: undefined", so where it cut a
            // tree could not be read back).
            if (bot.output) console.log(`[action] ${label || 'the action'} was interrupted; its output: ${shortenOutput(String(bot.output), 2000)}`);
            bot.output = '';
            return '';
        }
        const output = shortenOutput(String(bot.output ?? ''));
        bot.output = '';
        return output;
    }

    _startTimeout(TIMEOUT_MINS = 10) {
        return setTimeout(async () => {
            console.warn(`Code execution timed out after ${TIMEOUT_MINS} minutes. Attempting force stop.`);
            this.timedout = true;
            this.agent.history.add('system', `Code execution timed out after ${TIMEOUT_MINS} minutes. Attempting force stop.`);
            await this.stop(); // last attempt to stop
        }, TIMEOUT_MINS * 60 * 1000);
    }

}

/** An action's output as the agent reads it: whole when short, else its first and last part. */
export function shortenOutput(output, MAX_OUT = 500) {
    if (output.length > MAX_OUT) {
        return `Action output is very long (${output.length} chars) and has been shortened.\n
          First outputs:\n${output.substring(0, MAX_OUT / 2)}\n...skipping many lines.\nFinal outputs:\n ${output.substring(output.length - MAX_OUT / 2)}`;
    }
    return 'Action output:\n' + output;
}
