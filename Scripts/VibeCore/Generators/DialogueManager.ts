import {DialogueFragment, DialogueGenerator, DialogueInput} from './DialogueGenerator';
import {GeneratorContext} from '../Core';

/**
 * Per-request input from the C++ broadcast layer.
 * Tolerated field casing is resolved at the Entry boundary; this type is the
 * canonical shape the manager consumes.
 */
export interface DialogueRequestContext {
    readonly handleId: number;
    readonly sessionId: string;
    readonly lastChoiceId: string;
}

/**
 * Per-session state owned by the manager. `history` is the ordered list of
 * fragments already produced for this session; `lastChoiceId` is the
 * outstanding choice (consumed by the next request, then cleared).
 */
export interface DialogueSessionState {
    history: DialogueFragment[];
    lastChoiceId: string;
}

/**
 * Owns dialogue history per sessionId; delegates generation to a
 * stateless `DialogueGenerator`. Stateless C++ side, stateful TS side.
 */
export class DialogueManager {
    private readonly sessions = new Map<string, DialogueSessionState>();
    private readonly generator: DialogueGenerator;

    constructor(generator: DialogueGenerator) {
        this.generator = generator;
    }

    /**
     * Get-or-create state for `ctx.sessionId`; set the pending lastChoiceId if
     * the broadcast carries one; ask the generator for the next fragment using
     * the current history; append the fragment; clear the consumed
     * lastChoiceId; evict if the fragment ends the session. Returns the
     * fragment the caller must publish to C++.
     */
    async request(ctx: DialogueRequestContext, genCtx: GeneratorContext): Promise<DialogueFragment> {
        let state = this.sessions.get(ctx.sessionId);
        if (!state) {
            state = {history: [], lastChoiceId: ''};
            this.sessions.set(ctx.sessionId, state);
        }
        if (ctx.lastChoiceId) {
            state.lastChoiceId = ctx.lastChoiceId;
        }
        const input: DialogueInput = {
            history: state.history,
            lastChoiceId: state.lastChoiceId || undefined,
        };
        const fragment = await this.generator.generate(input, genCtx);
        state.history.push(fragment);
        state.lastChoiceId = '';
        if (fragment.mode === 'end') {
            this.sessions.delete(ctx.sessionId);
        }
        return fragment;
    }

    /**
     * Remove a session's state. Idempotent: deleting an unknown or already
     * removed id is a no-op and never throws.
     */
    evict(sessionId: string): void {
        this.sessions.delete(sessionId);
    }

    /**
     * Read-only snapshot of a session's state, or `undefined` if the session
     * has no state (e.g. never seen, or already evicted). The returned object
     * is frozen and its `history` array is a defensive copy.
     */
    getState(sessionId: string): Readonly<DialogueSessionState> | undefined {
        const state = this.sessions.get(sessionId);
        if (!state) {
            return undefined;
        }
        const snapshot: DialogueSessionState = {
            history: state.history.slice(),
            lastChoiceId: state.lastChoiceId,
        };
        return Object.freeze(snapshot);
    }
}

/**
 * Translate a `DialogueFragment` into the exact PascalCase wire shape the
 * C++ side parses (case-sensitive `Lines` / `Mode` / `bHasChoice` /
 * `Choice`). `Choice` is omitted when the fragment has no options, so a
 * normal fragment does not leak an empty `Choice` key.
 */
export function toWireFragment(fragment: DialogueFragment): Record<string, unknown> {
    const hasOptions = fragment.choice !== undefined && fragment.choice.options.length > 0;
    const wire: Record<string, unknown> = {
        Lines: fragment.lines.map((line) => ({Speaker: line.speaker, Text: line.text})),
        Mode: fragment.mode,
        bHasChoice: fragment.mode === 'choice' && hasOptions,
    };
    if (hasOptions && fragment.choice !== undefined) {
        wire.Choice = {
            Options: fragment.choice.options.map((opt) => ({Id: opt.id, Label: opt.label})),
        };
    }
    return wire;
}
