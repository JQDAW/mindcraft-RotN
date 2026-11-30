import { getBlockId, getItemId, getAllBlocks, getAllItems } from "../../utils/mcdata.js";
import { suggestText } from "../library/name_suggest.js";
import { cobbleKindHint } from "../library/cobble.js";
import { canonicalName } from "../library/rotn_names.js";
import { actionsList } from './actions.js';
import settings from '../settings.js';
import { queryList } from './queries.js';
import { memoryMode, recordFailure, failureWhy, looksFailed, recordTouch } from '../memory_facts.js';
import { checkCanRun } from './preconditions.js';
import { resultLine } from '../library/results.js';

let suppressNoDomainWarning = true;

const commandList = queryList.concat(actionsList);
const commandMap = {};
for (let command of commandList) {
    commandMap[command.name] = command;
}

export function getCommand(name) {
    return commandMap[name];
}

/** The commands as the docs and the parser see them (round 17 P: a test checks a blocked one is gone). */
export function listCommands() {
    return commandList;
}

export function blacklistCommands(commands) {
    const unblockable = ['!stop', '!stats', '!inventory', '!goal'];
    for (let command_name of commands) {
        if (unblockable.includes(command_name)){
            console.warn(`Command ${command_name} is unblockable`);
            continue;
        }
        delete commandMap[command_name];
        // Round 17 P (#636 review nit): upstream's `delete commandList.find(...)` removed nothing, so a blocked
        // command stayed in commandList (and in every reader of it).
        const i = commandList.findIndex(command => command.name === command_name);
        if (i >= 0) commandList.splice(i, 1);
    }
}

const commandRegex = /!(\w+)(?:\(((?:-?\d+(?:\.\d+)?|true|false|"[^"]*")(?:\s*,\s*(?:-?\d+(?:\.\d+)?|true|false|"[^"]*"))*)\))?/
const argRegex = /-?\d+(?:\.\d+)?|true|false|"[^"]*"/g;

export function containsCommand(message) {
    const commandMatch = message.match(commandRegex);
    if (commandMatch)
        return "!" + commandMatch[1];
    return null;
}

export function commandExists(commandName) {
    if (!commandName.startsWith("!"))
        commandName = "!" + commandName;
    return commandMap[commandName] !== undefined;
}

/** Soak 20 (S20c-1): a name the registry knows, as an item or a block. */
const knownName = (n) => getItemId(n) != null || getBlockId(n) != null;

/**
 * Converts a string into a boolean.
 * @param {string} input
 * @returns {boolean | null} the boolean or `null` if it could not be parsed.
 * */
function parseBoolean(input) {
    switch(input.toLowerCase()) {
        case 'false': //These are interpreted as flase;
        case 'f':
        case '0':
        case 'off':
            return false;
        case 'true': //These are interpreted as true;
        case 't':
        case '1':
        case 'on':
            return true;
        default:
            return null;
    }
}

/**
 * @param {number} value - the value to check
 * @param {number} lowerBound
 * @param {number} upperBound
 * @param {string} endpointType - The type of the endpoints represented as a two character string. `'[)'` `'()'` 
 */
function checkInInterval(number, lowerBound, upperBound, endpointType) {
    switch (endpointType) {
        case '[)':
            return lowerBound <= number && number < upperBound;
        case '()':
            return lowerBound < number && number < upperBound;
        case '(]':
            return lowerBound < number && number <= upperBound;
        case '[]':
            return lowerBound <= number && number <= upperBound;
        default:
            throw new Error('Unknown endpoint type:', endpointType)
    }
}



/** Soak 13 (C3b): the registry's block or item names, for the closest-name hint on an unknown name. */
function registryNames(kind) {
    try { return (kind === 'blocks' ? getAllBlocks() : getAllItems()).map(b => b?.name).filter(Boolean); }
    catch { return []; }
}

// todo: handle arrays?
/**
 * Returns an object containing the command, the command name, and the comand parameters.
 * If parsing unsuccessful, returns an error message as a string.
 * @param {string} message - A message from a player or language model containing a command.
 * @returns {string | Object}
 */
export function parseCommandMessage(message) {
    const commandMatch = message.match(commandRegex);
    if (!commandMatch) return `Command is incorrectly formatted`;

    const commandName = "!"+commandMatch[1];

    let args;
    if (commandMatch[2]) args = commandMatch[2].match(argRegex);
    else args = [];

    const command = getCommand(commandName);
    if(!command) return `${commandName} is not a command.`

    const params = commandParams(command);
    const paramNames = commandParamNames(command);
    
    if (args.length !== params.length)
        return `Command ${command.name} was given ${args.length} args, but requires ${params.length} args.`;

    
    for (let i = 0; i < args.length; i++) {
        const param = params[i];
        //Remove any extra characters
        let arg = args[i].trim();
        if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'"))) {
            arg = arg.substring(1, arg.length-1);
        }
        
        //Convert to the correct type
        switch(param.type) {
            case 'int':
                arg = Number.parseInt(arg); break;
            case 'float':
                arg = Number.parseFloat(arg); break;
            case 'boolean':
                arg = parseBoolean(arg); break;
            case 'BlockName':
            case 'BlockOrItemName':
            case 'ItemName':
                // Soak 20 (S20c-1, plan item 4; j:2392-2419): only when the name as given is no known item or block and its
                // plural is ("dynamictrees:spruceseed" became "spruceseeds", "Invalid item type", 3 discards in a row).
                if ((arg.endsWith('plank') || arg.endsWith('seed')) && !knownName(arg) && knownName(arg + 's'))
                    arg += 's'; // add 's' to for common mistakes like "oak_plank" or "wheat_seed"
            case 'string':
                break;
            default:
                throw new Error(`Command '${commandName}' parameter '${paramNames[i]}' has an unknown type: ${param.type}`);
        }
        if(arg === null || Number.isNaN(arg))
            return `Error: Param '${paramNames[i]}' must be of type ${param.type}.`

        if(typeof arg === 'number') { //Check the domain of numbers
            const domain = param.domain;
            if(domain) {
                /**
                 * Javascript has a built in object for sets but not intervals.
                 * Currently the interval (lowerbound,upperbound] is represented as an Array: `[lowerbound, upperbound, '(]']`
                 */
                if (!domain[2]) domain[2] = '[)'; //By default, lower bound is included. Upper is not.

                if(!checkInInterval(arg, ...domain)) {
                    return `Error: Param '${paramNames[i]}' must be an element of ${domain[2][0]}${domain[0]}, ${domain[1]}${domain[2][1]}.`;
                    //Alternatively arg could be set to the nearest value in the domain.
                }
            } else if (!suppressNoDomainWarning) {
                console.warn(`Command '${commandName}' parameter '${paramNames[i]}' has no domain set. Expect any value [-Infinity, Infinity].`)
                suppressNoDomainWarning = true; //Don't spam console. Only give the warning once.
            }
        } else if(param.type === 'BlockName') { //Check that there is a block with this name
            if(getBlockId(arg) == null) return  `Invalid block type: ${arg}.${suggestText(arg, registryNames('blocks'))}`
            arg = canonicalName(arg, 'blocks') ?? arg; // the skills' name space (rotn_names.js, B1b)
        } else if(param.type === 'ItemName') { //Check that there is an item with this name
            if(getItemId(arg) == null) return `Invalid item type: ${arg}.${cobbleKindHint(arg) ?? suggestText(arg, registryNames('items'))}`
            arg = canonicalName(arg, 'items') ?? arg;
        } else if(param.type === 'BlockOrItemName') {
            if(getBlockId(arg) == null && getItemId(arg) == null) return  `Invalid block or item type: ${arg}.${cobbleKindHint(arg) ?? suggestText(arg, [...registryNames('blocks'), ...registryNames('items')])}`
            arg = canonicalName(arg, 'items') ?? canonicalName(arg, 'blocks') ?? arg;
        }
        args[i] = arg;
    }
    
    return { commandName, args };
}

export function truncCommandMessage(message) {
    const commandMatch = message.match(commandRegex);
    if (commandMatch) {
        return message.substring(0, commandMatch.index + commandMatch[0].length);
    }
    return message;
}

export function isAction(name) {
    return actionsList.find(action => action.name === name) !== undefined;
}

/**
 * @param {Object} command
 * @returns {Object[]} The command's parameters.
 */
function commandParams(command) {
    if (!command.params)
        return [];
    return Object.values(command.params);
}

/**
 * @param {Object} command
 * @returns {string[]} The names of the command's parameters.
 */
function commandParamNames(command) {
    if (!command.params)
        return [];
    return Object.keys(command.params);
}

function numParams(command) {
    return commandParams(command).length;
}

// context (optional, per call): { sender } when a player typed the command (the forced path in
// agent.js). It reaches perform as one extra last argument; commands that do not need it ignore it.
export async function executeCommand(agent, message, context = {}) {
    let parsed = parseCommandMessage(message);
    if (typeof parsed === 'string')
        return parsed; //The command was incorrectly formatted or an invalid input was given.
    else {
        console.log('parsed command:', parsed);
        const command = getCommand(parsed.commandName);
        let numArgs = 0;
        if (parsed.args) {
            numArgs = parsed.args.length;
        }
        if (numArgs !== numParams(command))
            return `Command ${command.name} was given ${numArgs} args, but requires ${numParams(command)} args.`;
        else {
            const cmdText = () => {
                const args = (parsed.args ?? []).map(a => (typeof a === 'string' ? JSON.stringify(a) : String(a))).join(', ');
                return `${command.name}${args ? `(${args})` : ''}`;
            };
            // Soak 18 B: every command's target (queries too): the facts see what the model keeps coming back to.
            try { recordTouch(agent.history?.facts, cmdText()); } catch { /* no touch */ }
            const record = (why, code = null) => {
                try {
                    recordFailure(agent.history?.facts, { cmd: cmdText(), why, code, pos: agent.bot?.entity?.position ?? null });
                } catch (err) { console.warn(`[memory] failure not recorded: ${err?.message ?? err}`); }
            };
            // Round 17 K: the command's precondition, before perform: a refusal stops nothing that runs, walks nowhere.
            const refusal = checkCanRun(command, agent, parsed.args, context);
            if (refusal) {
                console.log(resultLine(command.name, parsed.args, { ok: false, ...refusal }));
                if (isAction(command.name)) record(refusal.why, refusal.code);
                return refusal.why;
            }
            // Round 17 K: a perform that has a structured result hands it over in its own context (noteResult).
            const ctx = { ...context, _k: { result: null } };
            const result = await command.perform(agent, ...parsed.args, ctx);
            const r = ctx._k.result;
            if (r && result !== undefined) { // undefined: interrupted (runAsAction), nothing to say
                console.log(resultLine(command.name, parsed.args, r));
                if (!r.ok && r.code !== 'interrupted') record(r.why ?? failureWhy(result), r.code);
            }
            // Round 17 M: a failed action goes into the code-built memory's Recent failures (queries never do).
            else if (isAction(command.name) && looksFailed(result)) record(failureWhy(result));
            return result;
        }
    }
}

/** Round 17 P: the profile's docs_hidden list (profiles/rotn-bot.json), as a set. */
export function docsHidden(agent) {
    const list = agent?.prompter?.profile?.docs_hidden;
    return new Set(Array.isArray(list) ? list : []);
}
const TASK_COMMANDS = new Set(['!taskDone', '!taskFailed']);
function taskActive(agent) {
    try { return !!agent?.tasks?.current?.(); } catch { return false; }
}

export function getCommandDocs(agent) {
    const typeTranslations = {
        //This was added to keep the prompt the same as before type checks were implemented.
        //If the language model is giving invalid inputs changing this might help.
        'float':             'number',
        'int':               'number',
        'BlockName':         'string',
        'ItemName':          'string',
        'BlockOrItemName':   'string',
        'boolean':           'bool'
    }
    let docs = `\n*COMMAND DOCS\n You can use the following commands to perform actions and get information about the world. 
    Use the commands with the syntax: !commandName or !commandName("arg1", 1.2, ...) if the command takes arguments.\n
    Do not use codeblocks. Use double quotes for strings. Only use one command in each response, trailing commands and comments will be ignored.\n`;
    for (let command of commandList) {
        if (agent.blocked_actions.includes(command.name) || command.forcedOnly) {
            continue; // forcedOnly: only a player may type it (task commands, #146 review)
        }
        // Soak 15 (the lead): !newAction is refused at run time with allow_insecure_coding false (3 refusals in soak
        // 15, two with a correct pillar plan): the model is not offered it.
        if (command.name === '!newAction' && !settings.allow_insecure_coding) continue;
        // Round 17 M: notes are kept only with the code-built memory.
        if (command.name === '!note' && memoryMode(agent) !== 'code') continue;
        // Round 17 P (the lead's decision 3): commands the bot never needs, hidden from the docs only (a task giver may
        // still type them): the profile's docs_hidden. !taskDone and !taskFailed are shown while a player task runs
        // (its goal tells the model to use them, priority.js).
        if (docsHidden(agent).has(command.name) && !(TASK_COMMANDS.has(command.name) && taskActive(agent))) continue;
        docs += command.name + ': ' + command.description + '\n';
        if (command.params) {
            docs += 'Params:\n';
            for (let param in command.params) {
                docs += `${param}: (${typeTranslations[command.params[param].type]??command.params[param].type}) ${command.params[param].description}\n`;
            }
        }
    }
    return docs + '*\n';
}
